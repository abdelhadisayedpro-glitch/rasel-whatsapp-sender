import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(__dirname, '..', 'data');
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
  checkOnWhatsApp: false, // اختياري: التحقق من وجود الرقم على واتساب قبل الإرسال
  currentTemplate: DEFAULT_TEMPLATES[0].content,
};

function createDefaultStore() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
    recipients: [],
    updatedAt: new Date().toISOString(),
  };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export class Store {
  constructor() {
    ensureDataDir();
    this.data = this.load();
  }

  load() {
    try {
      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
          templates: Array.isArray(parsed.templates) && parsed.templates.length > 0
            ? parsed.templates
            : DEFAULT_TEMPLATES.map((t) => ({ ...t })),
          recipients: Array.isArray(parsed.recipients) ? parsed.recipients : [],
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
    ensureDataDir();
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
    if (typeof patch.cooldownEnabled === 'boolean') {
      next.cooldownEnabled = patch.cooldownEnabled;
    }
    if (patch.cooldownEvery !== undefined) {
      next.cooldownEvery = Math.max(1, Math.min(500, Math.round(Number(patch.cooldownEvery) || 10)));
    }
    if (patch.cooldownDuration !== undefined) {
      next.cooldownDuration = Math.max(5, Math.min(3600, Math.round(Number(patch.cooldownDuration) || 120)));
    }
    if (typeof patch.soundEnabled === 'boolean') {
      next.soundEnabled = patch.soundEnabled;
    }
    if (typeof patch.checkOnWhatsApp === 'boolean') {
      next.checkOnWhatsApp = patch.checkOnWhatsApp;
    }
    if (typeof patch.currentTemplate === 'string') {
      next.currentTemplate = patch.currentTemplate;
    }
    this.data.settings = next;
    this.saveImmediate();
    return next;
  }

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
    if (this.data.templates.length === before) {
      return false;
    }
    this.saveImmediate();
    return true;
  }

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
}
