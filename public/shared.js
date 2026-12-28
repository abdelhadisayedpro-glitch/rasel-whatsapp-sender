/**
 * دوال مساعدة للواجهة: تنسيق واتساب الآمن، Spintax، الأرقام، الوقت
 */

export const SAMPLE_DATA_TEXT = `رقم الهاتف, الاسم, المنتج, الكود
٠١٠١٢٣٤٥٦٧٨, أحمد محمد, باقة العناية المتكاملة, SAVE15
011-9876-5432, سارة محمود, عرض الصيف الخاص, SUMMER20
+20 12 3456 7890, عمر خالد, جهاز قياس ذكي, SMART10
01555544433, ندى علي, كتاب التسويق العملي, BOOK25
01012345678, أحمد مكرر, باقة العناية, DUP01
0501234567, فيصل العتيبي, اشتراك سنوي, VIP99
12345, رقم خاطئ, تجربة, BAD01`;

export function normalizeDigits(str = '') {
  const ai = '٠١٢٣٤٥٦٧٨٩';
  const ei = '۰۱۲۳۴۵۶۷۸۹';
  let out = '';
  for (const ch of String(str)) {
    const i1 = ai.indexOf(ch);
    if (i1 !== -1) {
      out += i1;
      continue;
    }
    const i2 = ei.indexOf(ch);
    if (i2 !== -1) {
      out += i2;
      continue;
    }
    out += ch;
  }
  return out;
}

export function resolveSpintax(template = '') {
  let text = String(template);
  const pattern = /\{([^{}]*\|[^{}]*)\}/g;
  let guard = 0;
  while (pattern.test(text) && guard < 15) {
    text = text.replace(pattern, (_, options) => {
      const choices = options.split('|');
      return choices[Math.floor(Math.random() * choices.length)];
    });
    guard++;
  }
  return text;
}

export function renderMessageClient(template = '', contact = {}) {
  const spun = resolveSpintax(template);
  const name = (contact.name || '').trim();
  const product = (contact.product || '').trim();
  const code = (contact.code || '').trim();
  const phone = (contact.phone || '').trim();

  return spun
    .replace(/\{\s*(name|الاسم|اسم)\s*\}/gi, name || 'عميلنا العزيز')
    .replace(/\{\s*(product|المنتج|منتج)\s*\}/gi, product || 'المنتج')
    .replace(/\{\s*(code|الكود|كود)\s*\}/gi, code || 'CODE10')
    .replace(/\{\s*(phone|الهاتف|الرقم)\s*\}/gi, phone)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** تحويل تنسيقات واتساب (*عريض*، _مائل_، ~مشطوب~، ```كود```) إلى HTML آمن */
export function formatWhatsAppPreviewHtml(text = '') {
  let safe = escapeHtml(text);

  // كود متعدد الأسطر
  safe = safe.replace(/```([\s\S]*?)```/g, '<code class="wa-code">$1</code>');
  // كود سطري
  safe = safe.replace(/`([^`\n]+)`/g, '<code class="wa-code">$1</code>');
  // عريض *نص*
  safe = safe.replace(/(^|[\s(\[.,!?،])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?=$|[\s)\].!,?،:])/g, '$1<strong>$2</strong>');
  // مائل _نص_
  safe = safe.replace(/(^|[\s(\[.,!?،])_([^\s_](?:[^_\n]*[^\s_])?)_(?=$|[\s)\].!,?،:])/g, '$1<em>$2</em>');
  // مشطوب ~نص~
  safe = safe.replace(/(^|[\s(\[.,!?،])~([^\s~](?:[^~\n]*[^\s~])?)~(?=$|[\s)\].!,?،:])/g, '$1<s>$2</s>');
  // تحويل السطور الجديدة
  safe = safe.replace(/\n/g, '<br>');

  return safe;
}

export function formatDurationAr(totalSeconds = 0) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (s === 0) return '0 ث';
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const parts = [];
  if (hrs > 0) parts.push(`${hrs} س`);
  if (mins > 0) parts.push(`${mins} د`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs} ث`);
  return parts.join(' ');
}

export function formatClockTimer(totalSeconds = 0) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimeShort(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '—';
  }
}

export function getStatusLabel(status) {
  switch (status) {
    case 'sent':
      return 'تم الإرسال';
    case 'failed':
      return 'فشل';
    case 'skipped':
      return 'متخطّى';
    case 'pending':
    default:
      return 'في الانتظار';
  }
}

export function estimateTotalSecondsClient(pendingCount, settings = {}) {
  if (pendingCount <= 0) return 0;
  const intervals = Math.max(0, pendingCount - 1);
  const avgDelay =
    settings.delayMode === 'fixed'
      ? Math.max(1, Number(settings.fixedDelay) || 10)
      : (Math.max(1, Number(settings.minDelay) || 10) + Math.max(1, Number(settings.maxDelay) || 25)) / 2;

  let total = intervals * avgDelay + pendingCount * 1.2;
  if (settings.cooldownEnabled) {
    const every = Math.max(1, Number(settings.cooldownEvery) || 10);
    const dur = Math.max(5, Number(settings.cooldownDuration) || 120);
    const count = Math.floor((pendingCount - 1) / every);
    if (count > 0) total += count * dur;
  }
  return Math.round(total);
}

/** مشغل تنبيه صوتي خفيف عبر Web Audio API */
export class SoundNotifier {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _tone(freq, startOffset, duration, volume = 0.08, type = 'sine') {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.03);
  }

  play(kind = 'tick_done', force = false) {
    if (!force && !this.enabled) return;
    try {
      if (kind === 'completed') {
        this._tone(523.25, 0, 0.16, 0.09, 'triangle');
        this._tone(659.25, 0.14, 0.16, 0.09, 'triangle');
        this._tone(783.99, 0.28, 0.28, 0.1, 'triangle');
      } else if (kind === 'cooldown_done') {
        this._tone(440, 0, 0.14, 0.08, 'sine');
        this._tone(660, 0.16, 0.2, 0.09, 'sine');
      } else if (kind === 'error') {
        this._tone(300, 0, 0.18, 0.08, 'sawtooth');
        this._tone(240, 0.2, 0.22, 0.07, 'sawtooth');
      } else {
        // tick_done / test
        this._tone(587.33, 0, 0.12, 0.06, 'sine');
        this._tone(880, 0.1, 0.16, 0.05, 'sine');
      }
    } catch {
      // ignore audio restrictions
    }
  }
}
