import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, '..', 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const STORE_FILE = path.join(DATA_DIR, 'store.json');

export const DEFAULT_TEMPLATES = [
  {
    id: 'tpl-welcome',
    name: 'ترحيب وعرض خاص',
    content:
      '{أهلاً|السلام عليكم|مرحباً} *{name}* ✨\n\n{يسعدنا تواصلك معنا|نتشرف بخدمتك اليوم}! بخصوص *{المنتج}*، جهزنا لك تفاصيل العرض وكود الخصم الخاص بك:\n\n🏷️ الكود: *{الكود}*\n\n{لو عندك أي استفسار رد على الرسالة وهنساعدك فوراً|أخبرنا إذا كنت ترغب في إتمام الطلب أو لديك أي سؤال} 🌿',
    isDefault: true,
    createdAt: new Date().toISOString(),
  },
  {
    id: 'tpl-order-confirm',
    name: 'تأكيد طلب',
    content:
      '{أهلاً|مرحباً} {name} 👋\n\nنؤكد استلام طلبك لـ *{المنتج}* بنجاح ✅\nرقم/كود الطلب: *{الكود}*\n\n{سيتم التواصل معك قريباً لتأكيد موعد التوصيل|جاري تجهيز طلبك وسنبلغك فور خروجه للشحن}.\nشكراً لاختيارك لنا! 💙',
    isDefault: true,
    createdAt: new Date().toISOString(),
  },
  {
    id: 'tpl-followup',
    name: 'متابعة لطيفة',
    content:
      '{السلام عليكم|أهلاً|مساء الخير} {name} 🌸\n\n{حبينا نطمئن|نود التأكد} بخصوص تجربتك مع *{المنتج}* (كود: {الكود}).\n\n{رأيك يهمنا جداً|يسعدنا سماع ملاحظاتك في أي وقت}، ولو محتاج أي مساعدة إحنا في الخدمة دائماً!',
    isDefault: true,
    createdAt: new Date().toISOString(),
  },
];

export const DEFAULT_SETTINGS = {
  countryCode: '20',
  delayMode: 'random', // 'fixed' | 'random'
  fixedDelay: 15,
  minDelay: 10,
  maxDelay: 25,
  cooldownEnabled: true,
  cooldownEvery: 10,
  cooldownDuration: 120,
  soundEnabled: true,
  checkOnWhatsApp: false,
  currentTemplate: DEFAULT_TEMPLATES[0].content,
  // v3: Human typing simulation
  typingEnabled: true,
  typingMin: 2,
  typingMax: 5,
  // v3: Auto-pause on consecutive failures
  autoPauseEnabled: true,
  autoPauseThreshold: 4,
  // v3: Multi-template rotation
  rotationEnabled: false,
  rotationTemplateIds: [],
  // v3: Allowed hours & scheduler
  allowedHoursEnabled: false,
  allowedStartHour: 10,
  allowedEndHour: 22,
  scheduledStartAt: null,
  // v3: Media attachment metadata { id, filename, storedName, mimeType, size, kind }
  attachment: null,
};

function createDefaultStore() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
    recipients: [],
    blacklist: [],
    history: [],
    updatedAt: new Date().toISOString(),
  };
}

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export class Store {
  constructor() {
    ensureDirs();
    this.data = this.load();
  }

  load() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          templates:
            Array.isArray(parsed.templates) && parsed.templates.length > 0
              ? parsed.templates
              : DEFAULT_TEMPLATES.map((t) => ({ ...t })),
          recipients: Array.isArray(parsed.recipients) ? parsed.recipients : [],
          blacklist: Array.isArray(parsed.blacklist) ? parsed.blacklist : [],
          history: Array.isArray(parsed.history) ? parsed.history : [],
          updatedAt: parsed.updatedAt || new Date().toISOString(),
        };
      }
    } catch (err) {
      console.error('[Store] تعذر قراءة ملف البيانات، سيتم إنشاء إعدادات افتراضية:', err.message);
    }
    const fresh = createDefaultStore();
    this.saveImmediate(fresh);
    return fresh;
  }

  saveImmediate(obj = this.data) {
    ensureDirs();
    obj.updatedAt = new Date().toISOString();
    const tmp = `${STORE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_FILE);
  }

  save() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try {
        this.saveImmediate();
      } catch (err) {
        console.error('[Store] خطأ أثناء حفظ البيانات:', err.message);
      }
    }, 150);
  }

  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch = {}) {
    const next = { ...this.data.settings };
    if (typeof patch.countryCode === 'string') {
      next.countryCode = patch.countryCode.replace(/\D/g, '') || '20';
    }
    if (patch.delayMode === 'fixed' || patch.delayMode === 'random') {
      next.delayMode = patch.delayMode;
    }
    if (patch.fixedDelay !== undefined) {
      next.fixedDelay = Math.max(1, Math.min(3600, Math.round(Number(patch.fixedDelay) || 10)));
    }
    if (patch.minDelay !== undefined) {
      next.minDelay = Math.max(1, Math.min(3600, Math.round(Number(patch.minDelay) || 10)));
    }
    if (patch.maxDelay !== undefined) {
      next.maxDelay = Math.max(1, Math.min(3600, Math.round(Number(patch.maxDelay) || 25)));
    }
    if (next.minDelay > next.maxDelay) {
      const tmp = next.minDelay;
      next.minDelay = next.maxDelay;
      next.maxDelay = tmp;
    }
    if (typeof patch.cooldownEnabled === 'boolean') next.cooldownEnabled = patch.cooldownEnabled;
    if (patch.cooldownEvery !== undefined) {
      next.cooldownEvery = Math.max(1, Math.min(500, Math.round(Number(patch.cooldownEvery) || 10)));
    }
    if (patch.cooldownDuration !== undefined) {
      next.cooldownDuration = Math.max(5, Math.min(3600, Math.round(Number(patch.cooldownDuration) || 120)));
    }
    if (typeof patch.soundEnabled === 'boolean') next.soundEnabled = patch.soundEnabled;
    if (typeof patch.checkOnWhatsApp === 'boolean') next.checkOnWhatsApp = patch.checkOnWhatsApp;
    if (typeof patch.currentTemplate === 'string') next.currentTemplate = patch.currentTemplate;

    // v3: Human typing simulation
    if (typeof patch.typingEnabled === 'boolean') next.typingEnabled = patch.typingEnabled;
    if (patch.typingMin !== undefined) {
      next.typingMin = Math.max(1, Math.min(30, Math.round(Number(patch.typingMin) || 2)));
    }
    if (patch.typingMax !== undefined) {
      next.typingMax = Math.max(1, Math.min(30, Math.round(Number(patch.typingMax) || 5)));
    }
    if (next.typingMin > next.typingMax) {
      const tmp = next.typingMin;
      next.typingMin = next.typingMax;
      next.typingMax = tmp;
    }

    // v3: Auto-pause on consecutive failures
    if (typeof patch.autoPauseEnabled === 'boolean') next.autoPauseEnabled = patch.autoPauseEnabled;
    if (patch.autoPauseThreshold !== undefined) {
      next.autoPauseThreshold = Math.max(1, Math.min(50, Math.round(Number(patch.autoPauseThreshold) || 4)));
    }

    // v3: Multi-template rotation
    if (typeof patch.rotationEnabled === 'boolean') next.rotationEnabled = patch.rotationEnabled;
    if (Array.isArray(patch.rotationTemplateIds)) {
      const validIds = new Set(this.data.templates.map((t) => t.id));
      next.rotationTemplateIds = [...new Set(patch.rotationTemplateIds.filter((id) => validIds.has(id)))];
    }

    // v3: Allowed hours & scheduler
    if (typeof patch.allowedHoursEnabled === 'boolean') next.allowedHoursEnabled = patch.allowedHoursEnabled;
    if (patch.allowedStartHour !== undefined) {
      next.allowedStartHour = Math.max(0, Math.min(23, Math.round(Number(patch.allowedStartHour) || 0)));
    }
    if (patch.allowedEndHour !== undefined) {
      next.allowedEndHour = Math.max(0, Math.min(23, Math.round(Number(patch.allowedEndHour) || 0)));
    }
    if (patch.scheduledStartAt === null || patch.scheduledStartAt === '') {
      next.scheduledStartAt = null;
    } else if (typeof patch.scheduledStartAt === 'string') {
      const ts = Date.parse(patch.scheduledStartAt);
      next.scheduledStartAt = Number.isFinite(ts) ? new Date(ts).toISOString() : null;
    }

    this.data.settings = next;
    this.saveImmediate();
    return next;
  }

  /* ---------- Attachment ---------- */
  getAttachment() {
    const att = this.data.settings.attachment;
    if (!att || !att.storedName) return null;
    const fullPath = path.join(UPLOADS_DIR, path.basename(att.storedName));
    if (!fs.existsSync(fullPath)) return null;
    return { ...att, fullPath };
  }

  setAttachment(attMeta) {
    // Delete previous file if exists
    this.clearAttachment();
    this.data.settings.attachment = attMeta;
    this.saveImmediate();
    return attMeta;
  }

  clearAttachment() {
    const old = this.data.settings.attachment;
    if (old?.storedName) {
      try {
        const oldPath = path.join(UPLOADS_DIR, path.basename(old.storedName));
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // ignore
      }
    }
    this.data.settings.attachment = null;
    this.saveImmediate();
  }

  /* ---------- Templates ---------- */
  getTemplates() {
    return this.data.templates;
  }

  addTemplate(name, content) {
    const cleanName = String(name || '').trim();
    const cleanContent = String(content || '').trim();
    if (!cleanName || !cleanContent) {
      throw new Error('يرجى إدخال اسم القالب ونص الرسالة');
    }
    const tpl = {
      id: `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      content: cleanContent,
      isDefault: false,
      createdAt: new Date().toISOString(),
    };
    this.data.templates.unshift(tpl);
    this.saveImmediate();
    return tpl;
  }

  deleteTemplate(id) {
    const before = this.data.templates.length;
    this.data.templates = this.data.templates.filter((t) => t.id !== id);
    if (this.data.templates.length === before) return false;
    if (Array.isArray(this.data.settings.rotationTemplateIds)) {
      this.data.settings.rotationTemplateIds = this.data.settings.rotationTemplateIds.filter((x) => x !== id);
    }
    this.saveImmediate();
    return true;
  }

  /* ---------- Recipients ---------- */
  getRecipients() {
    return this.data.recipients;
  }

  setRecipients(list) {
    this.data.recipients = list;
    this.saveImmediate();
    return this.data.recipients;
  }

  appendRecipients(newItems) {
    this.data.recipients.push(...newItems);
    this.saveImmediate();
    return this.data.recipients;
  }

  updateRecipient(id, patch) {
    const item = this.data.recipients.find((r) => r.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    this.save();
    return item;
  }

  removeRecipient(id) {
    const idx = this.data.recipients.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    this.data.recipients.splice(idx, 1);
    this.saveImmediate();
    return true;
  }

  clearRecipients() {
    this.data.recipients = [];
    this.saveImmediate();
  }

  resetRecipientsStatus() {
    for (const r of this.data.recipients) {
      r.status = 'pending';
      r.sentAt = null;
      r.renderedMessage = '';
      r.error = '';
      r.templateName = '';
    }
    this.saveImmediate();
    return this.data.recipients;
  }

  retryFailedRecipients() {
    let count = 0;
    for (const r of this.data.recipients) {
      if (r.status === 'failed') {
        r.status = 'pending';
        r.error = '';
        count++;
      }
    }
    if (count > 0) this.saveImmediate();
    return { count, recipients: this.data.recipients };
  }

  /* ---------- Blacklist ---------- */
  getBlacklist() {
    return this.data.blacklist;
  }

  getBlacklistSet() {
    return new Set(this.data.blacklist.map((b) => b.phone));
  }

  addToBlacklist(entries = []) {
    const existing = this.getBlacklistSet();
    let added = 0;
    for (const entry of entries) {
      const phone = String(entry.phone || '').replace(/\D/g, '');
      if (!phone || existing.has(phone)) continue;
      existing.add(phone);
      this.data.blacklist.unshift({
        phone,
        note: String(entry.note || '').trim(),
        addedAt: new Date().toISOString(),
      });
      added++;
    }
    if (added > 0) this.saveImmediate();
    return { added, blacklist: this.data.blacklist };
  }

  removeFromBlacklist(phone) {
    const clean = String(phone || '').replace(/\D/g, '');
    const before = this.data.blacklist.length;
    this.data.blacklist = this.data.blacklist.filter((b) => b.phone !== clean);
    if (this.data.blacklist.length === before) return false;
    this.saveImmediate();
    return true;
  }

  /* ---------- Campaign History ---------- */
  getHistory() {
    return this.data.history.map(({ recipientsSnapshot, ...summary }) => ({
      ...summary,
      hasReport: Array.isArray(recipientsSnapshot) && recipientsSnapshot.length > 0,
    }));
  }

  getHistoryEntry(id) {
    return this.data.history.find((h) => h.id === id) || null;
  }

  archiveCampaign({ name = '', startedAt = null, finishedAt = null, stats = {} } = {}) {
    const recipients = this.data.recipients;
    if (!recipients || recipients.length === 0) return null;
    const nowIso = new Date().toISOString();
    const label =
      String(name || '').trim() ||
      `حملة ${new Date().toLocaleDateString('ar-EG', { day: '2-digit', month: '2-digit', year: 'numeric' })} — ${new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
    const entry = {
      id: `hist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: label,
      startedAt: startedAt || nowIso,
      finishedAt: finishedAt || nowIso,
      stats: {
        total: stats.total ?? recipients.length,
        sent: stats.sent ?? recipients.filter((r) => r.status === 'sent').length,
        failed: stats.failed ?? recipients.filter((r) => r.status === 'failed').length,
        skipped: stats.skipped ?? recipients.filter((r) => r.status === 'skipped').length,
        pending: stats.pending ?? recipients.filter((r) => r.status === 'pending').length,
      },
      attachmentName: this.data.settings.attachment?.filename || '',
      recipientsSnapshot: recipients.map((r) => ({
        phone: r.phone,
        name: r.name || '',
        product: r.product || '',
        code: r.code || '',
        status: r.status,
        sentAt: r.sentAt || null,
        renderedMessage: r.renderedMessage || '',
        error: r.error || '',
        templateName: r.templateName || '',
      })),
    };
    this.data.history.unshift(entry);
    if (this.data.history.length > 30) {
      this.data.history = this.data.history.slice(0, 30);
    }
    this.saveImmediate();
    return entry;
  }

  deleteHistoryEntry(id) {
    const before = this.data.history.length;
    this.data.history = this.data.history.filter((h) => h.id !== id);
    if (this.data.history.length === before) return false;
    this.saveImmediate();
    return true;
  }
}
