/**
 * أدوات مشتركة لتنظيف أرقام الهواتف، تحليل CSV، وتوليد الرسائل (المتغيرات + Spintax)
 */

export const COUNTRY_CODES = [
  { code: '20', name: 'مصر', flag: '🇪🇬', localPrefix: '0', sample: '01012345678' },
  { code: '966', name: 'السعودية', flag: '🇸🇦', localPrefix: '0', sample: '0501234567' },
  { code: '971', name: 'الإمارات', flag: '🇦🇪', localPrefix: '0', sample: '0501234567' },
  { code: '965', name: 'الكويت', flag: '🇰🇼', localPrefix: '', sample: '50123456' },
  { code: '962', name: 'الأردن', flag: '🇯🇴', localPrefix: '0', sample: '0791234567' },
  { code: '974', name: 'قطر', flag: '🇶🇦', localPrefix: '', sample: '33123456' },
  { code: '212', name: 'المغرب', flag: '🇲🇦', localPrefix: '0', sample: '0612345678' },
];

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EXT_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';

/** تحويل الأرقام العربية/الفارسية إلى إنجليزية */
export function normalizeDigits(str = '') {
  let out = '';
  for (const ch of String(str)) {
    const ai = ARABIC_INDIC.indexOf(ch);
    if (ai !== -1) {
      out += ai;
      continue;
    }
    const ei = EXT_ARABIC_INDIC.indexOf(ch);
    if (ei !== -1) {
      out += ei;
      continue;
    }
    out += ch;
  }
  return out;
}

/** تنظيف كود الدولة الافتراضي */
export function normalizeCountryCode(rawCode = '20') {
  const digits = normalizeDigits(String(rawCode || '20')).replace(/\D/g, '');
  return digits || '20';
}

/**
 * تنظيف وتوحيد رقم هاتف مع كود الدولة الافتراضي
 * يرجع { valid, phone, reason }
 */
export function cleanPhoneNumber(rawPhone, defaultCountryCode = '20') {
  if (rawPhone === null || rawPhone === undefined) {
    return { valid: false, phone: '', reason: 'فارغ' };
  }
  const cc = normalizeCountryCode(defaultCountryCode);
  const normalized = normalizeDigits(String(rawPhone).trim());
  if (!normalized) {
    return { valid: false, phone: '', reason: 'فارغ' };
  }

  const hadPlus = normalized.trim().startsWith('+');
  let digits = normalized.replace(/\D/g, '');

  if (!digits) {
    return { valid: false, phone: '', reason: 'لا يحتوي على أرقام' };
  }

  // إزالة 00 الدولية من البداية
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // معالجة الأرقام المصرية بشكل خاص:
  // 010/011/012/015 (11 رقم) أو 10/11/12/15 (10 أرقام) عند اختيار كود مصر
  if (!hadPlus) {
    if (cc === '20') {
      if (/^01[0125]\d{8}$/.test(digits)) {
        digits = '20' + digits.slice(1);
      } else if (/^1[0125]\d{8}$/.test(digits)) {
        digits = '20' + digits;
      } else if (/^0\d{8,11}$/.test(digits)) {
        digits = cc + digits.slice(1);
      } else if (digits.length >= 7 && digits.length <= 10 && !digits.startsWith(cc)) {
        digits = cc + digits;
      }
    } else {
      // باقي الدول العربية أو كود مخصص
      if (digits.startsWith('0')) {
        // مثل 0501234567 -> 966501234567 أو 0791234567 -> 962791234567
        digits = cc + digits.replace(/^0+/, '');
      } else if (!digits.startsWith(cc)) {
        // إذا كان الرقم قصيراً محلياً (مثلاً 8-10 أرقام) نضيف كود الدولة
        const knownPrefixes = COUNTRY_CODES.map((c) => c.code);
        const alreadyInternational =
          digits.length >= 11 && knownPrefixes.some((p) => digits.startsWith(p));
        if (!alreadyInternational && digits.length <= 10) {
          digits = cc + digits;
        }
      }
    }
  }

  // إزالة أي أصفار زائدة مباشرة بعد كود الدولة في حالات مثل +20010...
  if (digits.startsWith('200') && /^2001[0125]\d{8}$/.test(digits)) {
    digits = '20' + digits.slice(3);
  }
  if (cc !== '20' && digits.startsWith(cc + '0') && digits.length >= cc.length + 9 && digits.length <= cc.length + 11) {
    digits = cc + digits.slice(cc.length + 1);
  }

  // التحقق من الطول الدولي المعقول (E.164: 8 إلى 15 رقم)
  if (digits.length < 8) {
    return { valid: false, phone: digits, reason: 'الرقم قصير جداً' };
  }
  if (digits.length > 15) {
    return { valid: false, phone: digits, reason: 'الرقم طويل جداً' };
  }

  // تحقق أدق لأرقام مصر
  if (digits.startsWith('20') && digits.length === 12 && !/^201[0125]\d{8}$/.test(digits)) {
    // نسمح بها فقط إذا لم تكن تبدأ بنمط خاطئ واضح مثل 2000...
    if (digits.startsWith('200')) {
      return { valid: false, phone: digits, reason: 'صيغة رقم مصري غير صحيحة' };
    }
  }

  return { valid: true, phone: digits, reason: '' };
}

/** كشف الفاصل في السطر أو النص */
function detectDelimiter(line) {
  if (line.includes('\t')) return '\t';
  const commas = (line.match(/,/g) || []).length;
  const semis = (line.match(/;/g) || []).length;
  if (semis > commas) return ';';
  return ',';
}

/** تحليل سطر CSV بسيط يدعم علامات التنصيص */
export function splitCsvLine(line, delimiter = ',') {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

/** تحديد هل الصف الأول هو صف عناوين */
function isHeaderRow(cells) {
  const joined = cells.join(' ').toLowerCase();
  const headerKeywords = [
    'phone', 'number', 'mobile', 'tel', 'whatsapp', 'name', 'product', 'code',
    'هاتف', 'رقم', 'موبايل', 'جوال', 'واتساب', 'تليفون', 'اسم', 'الاسم', 'منتج', 'المنتج', 'كود', 'الكود',
  ];
  // إذا احتوى أول عمود على كلمة عنوانية ولا يحتوي على 6 أرقام متتالية
  const firstDigits = normalizeDigits(cells[0] || '').replace(/\D/g, '');
  if (firstDigits.length >= 7) return false;
  return headerKeywords.some((kw) => joined.includes(kw));
}

/** استخراج خريطة الأعمدة من صف العناوين إن وجد */
function mapHeaderColumns(cells) {
  const map = { phone: 0, name: 1, product: 2, code: 3 };
  let matched = false;
  cells.forEach((raw, idx) => {
    const c = raw.toLowerCase().replace(/\s+/g, '');
    if (/(phone|number|mobile|tel|whatsapp|هاتف|رقم|موبايل|جوال|تليفون|واتساب)/.test(c)) {
      map.phone = idx;
      matched = true;
    } else if (/(name|customer|client|اسم|عميل)/.test(c)) {
      map.name = idx;
      matched = true;
    } else if (/(product|item|service|order|منتج|سلعة|خدمة|طلب)/.test(c)) {
      map.product = idx;
      matched = true;
    } else if (/(code|coupon|promo|ref|id|كود|كوبون|رمز|مرجع)/.test(c)) {
      map.code = idx;
      matched = true;
    }
  });
  return matched ? map : { phone: 0, name: 1, product: 2, code: 3 };
}

/**
 * تحليل نص متعدد الأسطر أو محتوى CSV واستخراج الأرقام النظيفة
 */
export function parseContactsInput(
  rawText,
  defaultCountryCode = '20',
  existingPhones = new Set(),
  blacklistedPhones = new Set()
) {
  const cleanText = String(rawText || '').replace(/^\uFEFF/, '');
  const rawLines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length === 0) {
    return {
      valid: [],
      duplicates: [],
      invalid: [],
      blacklisted: [],
      headerSkipped: false,
      stats: { totalLines: 0, validCount: 0, duplicateCount: 0, invalidCount: 0, blacklistedCount: 0 },
    };
  }

  const delimiter = detectDelimiter(rawLines[0]);
  let colMap = { phone: 0, name: 1, product: 2, code: 3 };
  let startIndex = 0;
  let headerSkipped = false;

  const firstCells = splitCsvLine(rawLines[0], delimiter);
  if (isHeaderRow(firstCells)) {
    colMap = mapHeaderColumns(firstCells);
    startIndex = 1;
    headerSkipped = true;
  }

  const seen = new Set(existingPhones);
  const valid = [];
  const duplicates = [];
  const invalid = [];
  const blacklisted = [];

  for (let i = startIndex; i < rawLines.length; i++) {
    const line = rawLines[i];
    const lineDelimiter = detectDelimiter(line);
    const cells = splitCsvLine(line, lineDelimiter);

    const rawPhone = cells[colMap.phone] ?? cells[0] ?? '';
    const name = (cells[colMap.name] ?? '').trim();
    const product = (cells[colMap.product] ?? '').trim();
    const code = (cells[colMap.code] ?? '').trim();

    const cleaned = cleanPhoneNumber(rawPhone, defaultCountryCode);
    if (!cleaned.valid) {
      invalid.push({ line: i + 1, raw: rawPhone || line, reason: cleaned.reason });
      continue;
    }

    if (blacklistedPhones.has(cleaned.phone)) {
      blacklisted.push({ line: i + 1, phone: cleaned.phone, name });
      continue;
    }

    if (seen.has(cleaned.phone)) {
      duplicates.push({ line: i + 1, phone: cleaned.phone, name });
      continue;
    }

    seen.add(cleaned.phone);
    valid.push({
      id: `${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      phone: cleaned.phone,
      name,
      product,
      code,
      status: 'pending', // pending | sent | failed | skipped
      sentAt: null,
      renderedMessage: '',
      error: '',
      templateName: '',
    });
  }

  return {
    valid,
    duplicates,
    invalid,
    blacklisted,
    headerSkipped,
    stats: {
      totalLines: rawLines.length - (headerSkipped ? 1 : 0),
      validCount: valid.length,
      duplicateCount: duplicates.length,
      invalidCount: invalid.length,
      blacklistedCount: blacklisted.length,
    },
  };
}

/**
 * تطبيق Spintax مع دعم التداخل {أهلاً|السلام عليكم|{مرحباً|حياك}}
 * لا يمس المتغيرات الديناميكية مثل {name} أو {المنتج} لأنها لا تحتوي على |
 */
export function resolveSpintax(template = '') {
  let text = String(template);
  const pattern = /\{([^{}]*\|[^{}]*)\}/g;
  let guard = 0;
  while (pattern.test(text) && guard < 15) {
    text = text.replace(pattern, (_, options) => {
      const choices = options.split('|');
      const idx = Math.floor(Math.random() * choices.length);
      return choices[idx];
    });
    guard++;
  }
  return text;
}

/**
 * استبدال المتغيرات الديناميكية وتطبيق Spintax
 */
export function renderMessageTemplate(template = '', contact = {}) {
  const afterSpin = resolveSpintax(template);
  const name = (contact.name || '').trim();
  const product = (contact.product || '').trim();
  const code = (contact.code || '').trim();
  const phone = (contact.phone || '').trim();

  return afterSpin
    .replace(/\{\s*(name|الاسم|اسم)\s*\}/gi, name || 'عميلنا العزيز')
    .replace(/\{\s*(product|المنتج|منتج)\s*\}/gi, product)
    .replace(/\{\s*(code|الكود|كود)\s*\}/gi, code)
    .replace(/\{\s*(phone|الهاتف|الرقم)\s*\}/gi, phone)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** ترجمة حالة الإرسال إلى العربية لتقرير CSV */
export function getStatusLabelAr(status) {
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

/** تهريب قيمة CSV */
function escapeCsvCell(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * توليد تقرير CSV بصيغة UTF-8 مع BOM ليفتح العربي بشكل سليم في Excel
 */
export function generateReportCsv(recipients = []) {
  const BOM = '\uFEFF';
  const headers = [
    'رقم الهاتف',
    'الاسم',
    'المنتج',
    'الكود',
    'الحالة',
    'وقت الإرسال',
    'اسم القالب',
    'نص الرسالة الفعلي المرسل',
    'ملاحظات / خطأ',
  ];

  const rows = recipients.map((r) => [
    r.phone,
    r.name || '',
    r.product || '',
    r.code || '',
    getStatusLabelAr(r.status),
    r.sentAt ? formatDateTimeAr(r.sentAt) : '',
    r.templateName || '',
    r.renderedMessage || '',
    r.error || '',
  ]);

  const lines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(','));
  return BOM + lines.join('\r\n');
}

export function formatDateTimeAr(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(isoString);
  }
}

/**
 * حساب عدد الثواني المتبقية حتى فتح نافذة الساعات المسموحة للإرسال
 * يرجع 0 إذا كان الوقت الحالي داخل النافذة المسموحة
 */
export function getSecondsUntilAllowedWindow(now = new Date(), startHour = 10, endHour = 22) {
  const s = Math.max(0, Math.min(23, Number(startHour) || 0));
  const e = Math.max(0, Math.min(23, Number(endHour) || 0));
  if (s === e) return 0; // نفس الساعة = مسموح طوال اليوم

  const curMinutes = now.getHours() * 60 + now.getMinutes();
  const curSeconds = now.getSeconds();
  const startMin = s * 60;
  const endMin = e * 60;

  let allowed = false;
  if (s < e) {
    allowed = curMinutes >= startMin && curMinutes < endMin;
  } else {
    // نافذة ليلية مثل 22 -> 6
    allowed = curMinutes >= startMin || curMinutes < endMin;
  }
  if (allowed) return 0;

  const target = new Date(now);
  target.setMinutes(0, 0, 0);
  target.setHours(s);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return Math.max(1, Math.ceil((target.getTime() - now.getTime()) / 1000) - (curSeconds > 0 ? 0 : 0));
}

/**
 * حساب الوقت التقريبي الكلي لإنهاء قائمة الانتظار (بالثواني)
 */
export function estimateTotalSeconds(pendingCount, settings = {}) {
  if (pendingCount <= 0) return 0;
  const intervals = Math.max(0, pendingCount - 1);
  const mode = settings.delayMode || 'random';
  const avgDelay =
    mode === 'fixed'
      ? Math.max(1, Number(settings.fixedDelay) || 10)
      : (Math.max(1, Number(settings.minDelay) || 10) + Math.max(1, Number(settings.maxDelay) || 25)) / 2;

  const avgTyping = settings.typingEnabled
    ? ((Number(settings.typingMin) || 2) + (Number(settings.typingMax) || 5)) / 2
    : 0;

  let total = intervals * avgDelay + pendingCount * (1.2 + avgTyping);

  if (settings.cooldownEnabled) {
    const every = Math.max(1, Number(settings.cooldownEvery) || 10);
    const duration = Math.max(1, Number(settings.cooldownDuration) || 120);
    const cooldownCount = Math.floor((pendingCount - 1) / every);
    if (cooldownCount > 0) {
      total += cooldownCount * duration;
    }
  }

  return Math.round(total);
}
