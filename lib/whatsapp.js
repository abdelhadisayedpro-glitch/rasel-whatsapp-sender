import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EventEmitter from 'node:events';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { cleanPhoneNumber } from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const AUTH_DIR = path.resolve(__dirname, '..', 'auth_info');

const logger = pino({ level: process.env.WA_LOG_LEVEL || 'silent' });

function removeAuthDir() {
  try {
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
  } catch (err) {
    console.error('[WhatsApp] تعذر حذف مجلد الجلسة:', err.message);
  }
}

function hasSavedSession() {
  try {
    return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
  } catch {
    return false;
  }
}

function formatPairingCode(code = '') {
  const clean = String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export class WhatsAppManager extends EventEmitter {
  constructor() {
    super();
    this.sock = null;
    this.status = 'disconnected'; // disconnected | connecting | qr | pairing | connected
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.pairingCode = null;
    this.pairingPhone = null;
    this.pairingRequestedAt = null;
    this.user = null; // { id, phone, name }
    this.lastError = '';
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.manualDisconnect = false;
    this.mode = 'qr'; // 'qr' | 'pairing'
    this.isStarting = false;
  }

  getState() {
    return {
      status: this.status,
      mode: this.mode,
      hasSavedSession: hasSavedSession(),
      qrDataUrl: this.qrDataUrl,
      qrUpdatedAt: this.qrUpdatedAt,
      pairingCode: this.pairingCode,
      pairingPhone: this.pairingPhone,
      pairingRequestedAt: this.pairingRequestedAt,
      user: this.user,
      lastError: this.lastError,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  emitState() {
    this.emit('state', this.getState());
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async destroySocket() {
    this.clearReconnectTimer();
    const oldSock = this.sock;
    this.sock = null;
    if (oldSock) {
      try {
        oldSock.ev.removeAllListeners();
      } catch {
        // ignore
      }
      try {
        oldSock.ws?.close?.();
      } catch {
        // ignore
      }
      try {
        oldSock.end?.(undefined);
      } catch {
        // ignore
      }
    }
  }

  /**
   * بدء جلسة موجودة تلقائياً عند تشغيل السيرفر إذا كان هناك مجلد auth_info
   */
  async autoResumeIfSaved() {
    if (hasSavedSession()) {
      console.log('[WhatsApp] تم العثور على جلسة محفوظة، جاري إعادة الاتصال تلقائياً...');
      this.connect({ mode: 'qr', fresh: false }).catch((err) => {
        console.error('[WhatsApp] فشل الاستئناف التلقائي:', err.message);
      });
    }
  }

  /**
   * بدء الربط عبر QR أو كود الاقتران
   */
  async connect({ mode = 'qr', phone = '', defaultCountryCode = '20', fresh = false } = {}) {
    if (this.isStarting) {
      throw new Error('جاري تهيئة الاتصال بالفعل، يرجى الانتظار لحظات');
    }

    let cleanedPhone = '';
    if (mode === 'pairing') {
      const parsed = cleanPhoneNumber(phone, defaultCountryCode);
      if (!parsed.valid) {
        throw new Error(`رقم الهاتف غير صالح لكود الاقتران: ${parsed.reason}`);
      }
      cleanedPhone = parsed.phone;
    }

    this.isStarting = true;
    this.manualDisconnect = false;
    this.mode = mode;
    this.lastError = '';
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.pairingPhone = mode === 'pairing' ? cleanedPhone : null;
    this.status = 'connecting';
    this.emitState();

    try {
      await this.destroySocket();
      if (fresh) {
        removeAuthDir();
      }

      if (!fs.existsSync(AUTH_DIR)) {
        fs.mkdirSync(AUTH_DIR, { recursive: true });
      }

      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

      let version;
      try {
        const fetched = await fetchLatestBaileysVersion();
        version = fetched?.version;
      } catch (err) {
        console.warn('[WhatsApp] تعذر جلب أحدث نسخة واتساب ويب، سيتم استخدام النسخة المدمجة:', err.message);
      }

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        logger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 45_000,
        defaultQueryTimeoutMs: 45_000,
      });

      this.sock = sock;

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (err) {
          console.error('[WhatsApp] تعذر حفظ بيانات الجلسة:', err.message);
        }
      });

      let pairingTriggered = false;

      const tryRequestPairing = async () => {
        if (pairingTriggered || mode !== 'pairing' || !cleanedPhone) return;
        if (state.creds.registered) return;
        pairingTriggered = true;
        try {
          // انتظار بسيط لضمان جاهزية قناة الاتصال قبل طلب الكود
          await new Promise((r) => setTimeout(r, 1500));
          if (this.sock !== sock || this.status === 'connected') return;
          const rawCode = await sock.requestPairingCode(cleanedPhone);
          this.pairingCode = formatPairingCode(rawCode);
          this.pairingRequestedAt = new Date().toISOString();
          this.status = 'pairing';
          this.lastError = '';
          this.emitState();
        } catch (err) {
          pairingTriggered = false;
          this.lastError = `تعذر توليد كود الاقتران: ${err?.message || 'حاول مرة أخرى'}`;
          this.status = 'disconnected';
          this.emitState();
        }
      };

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          if (mode === 'pairing' && !state.creds.registered) {
            await tryRequestPairing();
          } else {
            try {
              this.qrDataUrl = await QRCode.toDataURL(qr, {
                width: 320,
                margin: 2,
                color: {
                  dark: '#10241d',
                  light: '#ffffff',
                },
              });
              this.qrUpdatedAt = new Date().toISOString();
              this.status = 'qr';
              this.lastError = '';
              this.emitState();
            } catch (err) {
              this.lastError = `تعذر رسم رمز QR: ${err.message}`;
              this.emitState();
            }
          }
        }

        if (connection === 'open') {
          this.reconnectAttempts = 0;
          this.qrDataUrl = null;
          this.pairingCode = null;
          this.lastError = '';
          const normalized = sock.user?.id ? jidNormalizedUser(sock.user.id) : '';
          const phoneOnly = normalized ? normalized.split('@')[0].split(':')[0] : '';
          this.user = {
            id: normalized || sock.user?.id || '',
            phone: phoneOnly,
            name: sock.user?.name || sock.user?.verifiedName || 'حساب واتساب متصل',
          };
          this.status = 'connected';
          console.log(`[WhatsApp] تم الاتصال بنجاح: ${this.user.name} (${this.user.phone})`);
          this.emitState();
        }

        if (connection === 'close') {
          const statusCode =
            lastDisconnect?.error?.output?.statusCode ||
            lastDisconnect?.error?.statusCode ||
            0;
          const loggedOut = statusCode === DisconnectReason.loggedOut;
          const replaced = statusCode === DisconnectReason.connectionReplaced;
          const badSession = statusCode === DisconnectReason.badSession;

          this.sock = null;
          this.user = null;
          this.qrDataUrl = null;

          if (this.manualDisconnect) {
            this.status = 'disconnected';
            this.emitState();
            return;
          }

          if (loggedOut || badSession) {
            removeAuthDir();
            this.pairingCode = null;
            this.status = 'disconnected';
            this.lastError = loggedOut
              ? 'تم تسجيل الخروج من واتساب. يرجى إعادة الربط مرة أخرى.'
              : 'انتهت صلاحية الجلسة أو أصبحت غير صالحة. يرجى إعادة الربط.';
            this.emitState();
            return;
          }

          if (replaced) {
            this.status = 'disconnected';
            this.lastError = 'تم فتح الجلسة من مكان آخر. اضغط إعادة الربط لاستخدامها هنا.';
            this.emitState();
            return;
          }

          // إعادة الاتصال التلقائي مع backoff منطقي
          if (this.reconnectAttempts < 6) {
            this.reconnectAttempts += 1;
            const waitMs = Math.min(15_000, 1500 * this.reconnectAttempts);
            this.status = 'connecting';
            this.lastError = `انقطع الاتصال مؤقتاً (رمز ${statusCode || 'شبكة'})، جاري إعادة المحاولة (${this.reconnectAttempts}/6)...`;
            this.emitState();
            this.clearReconnectTimer();
            this.reconnectTimer = setTimeout(() => {
              this.connect({
                mode: state.creds.registered ? 'qr' : this.mode,
                phone: this.pairingPhone || '',
                fresh: false,
              }).catch((err) => {
                this.lastError = err.message;
                this.status = 'disconnected';
                this.emitState();
              });
            }, waitMs);
          } else {
            this.status = 'disconnected';
            this.lastError = 'تعذرت إعادة الاتصال التلقائي بعد عدة محاولات. اضغط "إعادة الربط".';
            this.emitState();
          }
        }
      });

      // في وضع كود الاقتران نبدأ الطلب إن لم يرسل qr فوراً
      if (mode === 'pairing' && !state.creds.registered) {
        setTimeout(() => {
          if (this.sock === sock && !pairingTriggered && this.status !== 'connected') {
            tryRequestPairing();
          }
        }, 2500);
      }
    } catch (err) {
      this.status = 'disconnected';
      this.lastError = `خطأ في بدء الاتصال: ${err?.message || String(err)}`;
      this.emitState();
      throw err;
    } finally {
      this.isStarting = false;
    }
  }

  /**
   * تسجيل الخروج وحذف الجلسة المحفوظة
   */
  async logout() {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    const sock = this.sock;
    this.sock = null;
    if (sock) {
      try {
        await sock.logout();
      } catch {
        // تجاهل الخطأ إذا كان الاتصال مغلقاً بالفعل
      }
      try {
        sock.end?.(undefined);
      } catch {
        // ignore
      }
    }
    removeAuthDir();
    this.status = 'disconnected';
    this.user = null;
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.pairingPhone = null;
    this.lastError = '';
    this.reconnectAttempts = 0;
    this.emitState();
  }

  /**
   * إلغاء الربط الجاري (دون حذف جلسة متصلة مسبقاً إن وجدت)
   */
  async cancelPending() {
    this.manualDisconnect = true;
    await this.destroySocket();
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.lastError = '';
    this.emitState();
  }

  /**
   * إرسال رسالة نصية أو مرفق (صورة / PDF) عبر واتساب ويب مع محاكاة "يكتب الآن..." الاختيارية
   */
  async sendTextMessage(
    phoneDigits,
    text,
    {
      checkExists = false,
      typingSeconds = 0,
      attachment = null, // { fullPath, mimeType, filename, kind: 'image' | 'document' }
    } = {}
  ) {
    if (this.status !== 'connected' || !this.sock) {
      throw new Error('واتساب غير متصل حالياً');
    }
    const cleanDigits = String(phoneDigits || '').replace(/\D/g, '');
    if (!cleanDigits) {
      throw new Error('رقم الهاتف غير صالح');
    }

    let targetJid = `${cleanDigits}@s.whatsapp.net`;

    if (checkExists) {
      try {
        const results = await this.sock.onWhatsApp(cleanDigits);
        const match = Array.isArray(results) ? results.find((r) => r?.exists) : null;
        if (!match) {
          throw new Error('الرقم غير مسجل على واتساب');
        }
        if (match.jid) {
          targetJid = match.jid;
        }
      } catch (err) {
        if (err.message === 'الرقم غير مسجل على واتساب') throw err;
      }
    }

    // محاكاة "يكتب الآن..." لإرسال طبيعي
    const typeSec = Math.max(0, Math.min(30, Number(typingSeconds) || 0));
    if (typeSec > 0) {
      try {
        await this.sock.sendPresenceUpdate('composing', targetJid);
        await new Promise((r) => setTimeout(r, typeSec * 1000));
        await this.sock.sendPresenceUpdate('paused', targetJid);
      } catch {
        // تجاهل لو تعذر تحديث الحالة
      }
    }

    let payload;
    if (attachment && attachment.fullPath && fs.existsSync(attachment.fullPath)) {
      const buffer = fs.readFileSync(attachment.fullPath);
      if (attachment.kind === 'image') {
        payload = {
          image: buffer,
          mimetype: attachment.mimeType || 'image/jpeg',
          caption: text || '',
        };
      } else {
        payload = {
          document: buffer,
          mimetype: attachment.mimeType || 'application/pdf',
          fileName: attachment.filename || 'file.pdf',
          caption: text || '',
        };
      }
    } else {
      payload = { text };
    }

    const res = await this.sock.sendMessage(targetJid, payload);
    return {
      messageId: res?.key?.id || '',
      jid: targetJid,
    };
  }
}
