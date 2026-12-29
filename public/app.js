import {
  SAMPLE_DATA_TEXT,
  SoundNotifier,
  escapeHtml,
  estimateTotalSecondsClient,
  formatClockTimer,
  formatDurationAr,
  formatTimeShort,
  formatWhatsAppPreviewHtml,
  getStatusLabel,
  normalizeDigits,
  renderMessageClient,
} from './shared.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const RING_CIRCUMFERENCE = 2 * Math.PI * 52;
const sound = new SoundNotifier();

const state = {
  activeTab: 'connect',
  linkMode: 'pairing',
  composerMobileView: 'edit',
  queueFilter: 'all',
  contactsQuery: '',
  queueQuery: '',
  whatsapp: { status: 'disconnected' },
  campaign: {
    state: 'idle',
    phase: 'idle',
    countdownSeconds: 0,
    countdownTotal: 0,
    sentSinceCooldown: 0,
    consecutiveFailures: 0,
    currentTemplateName: '',
    stats: { total: 0, sent: 0, pending: 0, skipped: 0, failed: 0, processed: 0, progressPct: 0, etaSeconds: 0 },
  },
  settings: {
    countryCode: '20',
    delayMode: 'random',
    fixedDelay: 15,
    minDelay: 10,
    maxDelay: 25,
    cooldownEnabled: true,
    cooldownEvery: 10,
    cooldownDuration: 120,
    soundEnabled: true,
    checkOnWhatsApp: false,
    typingEnabled: true,
    typingMin: 2,
    typingMax: 5,
    autoPauseEnabled: true,
    autoPauseThreshold: 4,
    rotationEnabled: false,
    rotationTemplateIds: [],
    allowedHoursEnabled: false,
    allowedStartHour: 10,
    allowedEndHour: 22,
    scheduledStartAt: null,
    attachment: null,
    currentTemplate: '',
  },
  templates: [],
  recipients: [],
  blacklist: [],
  history: [],
  sse: null,
  deferredPrompt: null,
  templateSaveTimer: null,
  settingsSaveTimer: null,
  previewSampleText: '',
};

/* ================= Theme ================= */

function applyTheme(theme) {
  const isDark = theme === 'dark';
  if (isDark) document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const icon = $('#theme-toggle-icon');
  if (icon) icon.textContent = isDark ? '☀️' : '🌙';
  const meta = $('#meta-theme-color');
  if (meta) meta.setAttribute('content', isDark ? '#111c18' : '#0b6e5f');
  try {
    localStorage.setItem('rasel_theme', isDark ? 'dark' : 'light');
  } catch {
    // ignore
  }
}

function initThemeIcon() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const icon = $('#theme-toggle-icon');
  if (icon) icon.textContent = isDark ? '☀️' : '🌙';
}

/* ================= Helpers ================= */

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `حدث خطأ غير متوقع (${res.status})`);
  }
  return data;
}

function toast(msg, type = 'default', duration = 3200) {
  const box = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type !== 'default' ? `toast-${type}` : ''}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toLocalDatetimeValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getEffectiveCountryCode() {
  const sel = $('#country-code-select').value;
  if (sel === 'custom') {
    return normalizeDigits($('#custom-cc-input').value).replace(/\D/g, '') || '20';
  }
  return sel || '20';
}

function syncCountryCodeControls(code = '20') {
  const presetValues = ['20', '966', '971', '965', '962', '974', '212'];
  if (presetValues.includes(String(code))) {
    $('#country-code-select').value = String(code);
    $('#custom-cc-wrap').classList.add('hidden');
  } else {
    $('#country-code-select').value = 'custom';
    $('#custom-cc-wrap').classList.remove('hidden');
    $('#custom-cc-input').value = String(code);
  }
  $('#pairing-cc-hint').textContent = `+${code}`;
}

function setAutosaveLabel(text) {
  const el = $('#autosave-indicator');
  if (el) el.textContent = text;
}

function saveSettingsDebounced(patch, fromEditor = false) {
  Object.assign(state.settings, patch);
  try {
    localStorage.setItem('rasel_settings_backup', JSON.stringify(state.settings));
  } catch {
    // ignore
  }
  if (fromEditor) setAutosaveLabel('جاري الحفظ...');
  updateEtaDisplays();
  if (state.settingsSaveTimer) clearTimeout(state.settingsSaveTimer);
  state.settingsSaveTimer = setTimeout(async () => {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (fromEditor) setAutosaveLabel('تم الحفظ ✓');
    } catch (err) {
      if (fromEditor) setAutosaveLabel('تعذر الحفظ');
      toast(err.message, 'error');
    }
  }, 240);
}

async function copyText(text, okMsg = 'تم النسخ بنجاح') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'success', 2000);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(okMsg, 'success', 2000);
  }
}

function matchesSearch(r, rawQuery) {
  const q = normalizeDigits(String(rawQuery || '')).trim().toLowerCase();
  if (!q) return true;
  const hay = `${r.phone || ''} ${r.name || ''} ${r.product || ''} ${r.code || ''}`.toLowerCase();
  return hay.includes(q);
}

function updateMobileBadges() {
  const total = state.recipients.length;
  const pending = state.recipients.filter((r) => r.status === 'pending').length;

  const mc = $('#m-badge-contacts');
  if (mc) {
    mc.textContent = total > 99 ? '99+' : String(total);
    mc.classList.toggle('hidden', total === 0);
  }
  const mp = $('#m-badge-pending');
  if (mp) {
    mp.textContent = pending > 99 ? '99+' : String(pending);
    mp.classList.toggle('hidden', pending === 0);
  }
}

/* ================= Navigation ================= */

function switchTab(tab) {
  state.activeTab = tab;
  $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  $$('.mobile-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  $$('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${tab}`));
  if (tab === 'composer') refreshPreview();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function setComposerMobileView(view) {
  state.composerMobileView = view;
  const isEdit = view === 'edit';
  $('#m-comp-edit').classList.toggle('active', isEdit);
  $('#m-comp-preview').classList.toggle('active', !isEdit);
  $('#composer-editor-card').classList.toggle('mobile-comp-hidden', !isEdit);
  $('#composer-preview-card').classList.toggle('mobile-comp-hidden', isEdit);
  if (!isEdit) refreshPreview();
}

function setLinkMode(mode) {
  state.linkMode = mode;
  $('#mode-btn-qr').classList.toggle('active', mode === 'qr');
  $('#mode-btn-qr').setAttribute('aria-selected', String(mode === 'qr'));
  $('#mode-btn-pairing').classList.toggle('active', mode === 'pairing');
  $('#mode-btn-pairing').setAttribute('aria-selected', String(mode === 'pairing'));
  $('#link-panel-qr').classList.toggle('hidden', mode !== 'qr');
  $('#link-panel-pairing').classList.toggle('hidden', mode !== 'pairing');
}

/* ================= Rendering ================= */

function renderWhatsAppState() {
  const wa = state.whatsapp || { status: 'disconnected' };
  const status = wa.status || 'disconnected';

  const headerBtn = $('#header-wa-status');
  const headerLbl = $('#header-wa-label');
  const pill = $('#wa-state-pill');
  const connectedBox = $('#wa-connected-box');
  const linkBox = $('#wa-link-box');
  const qrImg = $('#qr-image');
  const qrPlaceholder = $('#qr-placeholder');
  const qrSpinner = $('#qr-spinner');
  const btnCancel = $('#btn-cancel-link');
  const btnStartQr = $('#btn-start-qr');
  const pairingBox = $('#pairing-code-box');
  const errBox = $('#wa-error-box');

  headerBtn.className = `status-chip status-${status}`;
  $('#session-saved-text').textContent = wa.hasSavedSession ? 'محفوظة تلقائياً ✓' : 'غير محفوظة';

  if (status === 'connected') {
    headerLbl.textContent = wa.user?.name ? wa.user.name : 'متصل';
    pill.className = 'pill pill-success';
    pill.textContent = 'متصل';
    connectedBox.classList.remove('hidden');
    linkBox.classList.add('hidden');
    $('#wa-user-name').textContent = wa.user?.name || 'حساب واتساب متصل';
    $('#wa-user-phone').textContent = wa.user?.phone ? `+${wa.user.phone}` : '—';
  } else {
    connectedBox.classList.add('hidden');
    linkBox.classList.remove('hidden');

    if (status === 'connecting') {
      headerLbl.textContent = 'جاري الربط...';
      pill.className = 'pill pill-warn';
      pill.textContent = 'جاري الربط';
      qrImg.classList.add('hidden');
      qrPlaceholder.classList.add('hidden');
      qrSpinner.classList.remove('hidden');
      btnCancel.classList.remove('hidden');
      btnStartQr.disabled = true;
    } else if (status === 'qr') {
      headerLbl.textContent = 'امسح QR';
      pill.className = 'pill pill-warn';
      pill.textContent = 'بانتظار المسح';
      qrSpinner.classList.add('hidden');
      qrPlaceholder.classList.add('hidden');
      qrImg.src = wa.qrDataUrl || '';
      qrImg.classList.toggle('hidden', !wa.qrDataUrl);
      btnCancel.classList.remove('hidden');
      btnStartQr.disabled = false;
      btnStartQr.textContent = 'تحديث رمز QR';
      if (state.linkMode !== 'qr') setLinkMode('qr');
    } else if (status === 'pairing') {
      headerLbl.textContent = 'كود جاهز';
      pill.className = 'pill pill-warn';
      pill.textContent = 'أدخل الكود';
      qrSpinner.classList.add('hidden');
      qrImg.classList.add('hidden');
      qrPlaceholder.classList.remove('hidden');
      btnCancel.classList.remove('hidden');
      btnStartQr.disabled = false;
      if (state.linkMode !== 'pairing') setLinkMode('pairing');
    } else {
      headerLbl.textContent = 'غير متصل';
      pill.className = 'pill pill-neutral';
      pill.textContent = 'غير متصل';
      qrSpinner.classList.add('hidden');
      qrImg.classList.add('hidden');
      qrPlaceholder.classList.remove('hidden');
      btnCancel.classList.add('hidden');
      btnStartQr.disabled = false;
      btnStartQr.textContent = 'توليد QR Code للربط';
    }

    if (wa.pairingCode) {
      pairingBox.classList.remove('hidden');
      $('#pairing-code-text').textContent = wa.pairingCode;
    } else {
      pairingBox.classList.add('hidden');
    }

    if (wa.lastError) {
      errBox.textContent = wa.lastError;
      errBox.classList.remove('hidden');
    } else {
      errBox.classList.add('hidden');
    }
  }

  renderChecklist();
}

function renderChecklist() {
  const waOk = state.whatsapp?.status === 'connected';
  const contactsOk = state.recipients.length > 0;
  const tplOk = Boolean((state.settings.currentTemplate || '').trim() || state.settings.attachment);
  const runDone = state.campaign?.state === 'completed';

  $('#step-check-wa').classList.toggle('done', waOk);
  $('#step-check-contacts').classList.toggle('done', contactsOk);
  $('#step-check-template').classList.toggle('done', tplOk);
  $('#step-check-run').classList.toggle('done', runDone);
}

function renderAttachment() {
  const att = state.settings.attachment;
  const strip = $('#media-preview-strip');
  const thumb = $('#media-thumb');
  const pdfIcon = $('#media-pdf-icon');
  const bImg = $('#wa-bubble-img');
  const bDoc = $('#wa-bubble-doc');

  if (!att || !att.id) {
    strip.classList.add('hidden');
    bImg.classList.add('hidden');
    bDoc.classList.add('hidden');
    return;
  }

  const url = `/api/media/${encodeURIComponent(att.id)}`;
  strip.classList.remove('hidden');
  $('#media-name').textContent = att.filename || 'ملف مرفق';
  $('#media-size').textContent = formatBytes(att.size || 0);

  if (att.kind === 'image') {
    thumb.src = url;
    thumb.classList.remove('hidden');
    pdfIcon.classList.add('hidden');
    bImg.src = url;
    bImg.classList.remove('hidden');
    bDoc.classList.add('hidden');
  } else {
    thumb.classList.add('hidden');
    pdfIcon.classList.remove('hidden');
    bImg.classList.add('hidden');
    $('#wa-bubble-doc-name').textContent = att.filename || 'document.pdf';
    bDoc.classList.remove('hidden');
  }
}

function renderSettingsControls() {
  const s = state.settings;
  syncCountryCodeControls(s.countryCode || '20');

  const isFixed = s.delayMode === 'fixed';
  $('#delay-mode-fixed').classList.toggle('active', isFixed);
  $('#delay-mode-random').classList.toggle('active', !isFixed);
  $('#delay-fixed-panel').classList.toggle('hidden', !isFixed);
  $('#delay-random-panel').classList.toggle('hidden', isFixed);

  $('#fixed-delay-input').value = s.fixedDelay ?? 15;
  $('#fixed-delay-range').value = Math.min(180, s.fixedDelay ?? 15);
  $('#min-delay-input').value = s.minDelay ?? 10;
  $('#max-delay-input').value = s.maxDelay ?? 25;

  $('#cooldown-enabled').checked = Boolean(s.cooldownEnabled);
  $('#cooldown-every-input').value = s.cooldownEvery ?? 10;
  $('#cooldown-duration-input').value = s.cooldownDuration ?? 120;

  $('#sound-enabled').checked = Boolean(s.soundEnabled);
  $('#check-wa-exists').checked = Boolean(s.checkOnWhatsApp);
  sound.enabled = Boolean(s.soundEnabled);
  $('#sound-quick-icon').textContent = s.soundEnabled ? '🔊' : '🔇';

  // v3 settings
  $('#typing-enabled').checked = s.typingEnabled !== false;
  $('#typing-min-input').value = s.typingMin ?? 2;
  $('#typing-max-input').value = s.typingMax ?? 5;

  $('#autopause-enabled').checked = s.autoPauseEnabled !== false;
  $('#autopause-threshold-input').value = s.autoPauseThreshold ?? 4;

  $('#allowed-hours-enabled').checked = Boolean(s.allowedHoursEnabled);
  $('#allowed-start-input').value = s.allowedStartHour ?? 10;
  $('#allowed-end-input').value = s.allowedEndHour ?? 22;

  const schedInput = $('#schedule-start-input');
  if (document.activeElement !== schedInput) {
    schedInput.value = toLocalDatetimeValue(s.scheduledStartAt);
  }

  $('#rotation-enabled').checked = Boolean(s.rotationEnabled);
  $('#rotation-count').textContent = (s.rotationTemplateIds || []).length;

  const editor = $('#message-editor');
  if (document.activeElement !== editor && editor.value !== (s.currentTemplate || '')) {
    editor.value = s.currentTemplate || '';
  }

  renderAttachment();
  updateCharCounter();
  updateEtaDisplays();
}

function updateCharCounter() {
  const len = ($('#message-editor').value || '').length;
  $('#char-counter').textContent = `${len} حرف`;
}

function updateEtaDisplays() {
  const pendingCount = state.recipients.filter((r) => r.status === 'pending').length;
  const avgTyping = state.settings.typingEnabled
    ? ((Number(state.settings.typingMin) || 2) + (Number(state.settings.typingMax) || 5)) / 2
    : 0;
  const baseEta = estimateTotalSecondsClient(pendingCount, state.settings);
  const etaSec = pendingCount > 0 ? Math.round(baseEta + pendingCount * avgTyping) : 0;
  const formatted = formatDurationAr(etaSec);
  $('#eta-label').textContent = `الوقت التقريبي الكلي: ${formatted}`;
  $('#eta-inline-summary').textContent = `الوقت الكلي: ${formatted}`;
}

function getPreviewContact() {
  const first = state.recipients[0];
  if (first) {
    $('#preview-contact-label').textContent = `معاينة ببيانات: ${first.name || first.phone}`;
    return first;
  }
  $('#preview-contact-label').textContent = 'معاينة ببيانات مثال افتراضي';
  return {
    phone: '201012345678',
    name: 'أحمد محمد',
    product: 'باقة العناية المتكاملة',
    code: 'SAVE15',
  };
}

function refreshPreview() {
  const tpl = $('#message-editor').value || '';
  const sample = getPreviewContact();
  $('#wa-mock-name').textContent = sample.name || 'عميلنا العزيز';
  $('#wa-mock-phone').textContent = `+${sample.phone || '201012345678'}`;
  $('.wa-avatar').textContent = (sample.name || 'ع').trim().charAt(0) || 'ع';

  if (!tpl.trim()) {
    state.previewSampleText = '';
    $('#wa-preview-body').innerHTML = state.settings.attachment ? '' : 'اكتب نص الرسالة لمشاهدة المعاينة الحية هنا...';
    return;
  }
  const rendered = renderMessageClient(tpl, sample);
  state.previewSampleText = rendered;
  $('#wa-preview-body').innerHTML = formatWhatsAppPreviewHtml(rendered);
  const now = new Date();
  $('#wa-preview-time').textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function renderTemplates() {
  const container = $('#templates-list');
  const selectedIds = new Set(state.settings.rotationTemplateIds || []);
  $('#rotation-count').textContent = selectedIds.size;

  if (!state.templates || state.templates.length === 0) {
    container.innerHTML = '<p class="hint-text">لا توجد قوالب محفوظة بعد.</p>';
    return;
  }

  container.innerHTML = state.templates
    .map(
      (tpl) => `
      <div class="tpl-item" data-tpl-id="${escapeHtml(tpl.id)}">
        <div class="tpl-info">
          <div class="tpl-name">
            <span>${escapeHtml(tpl.name)}</span>
            ${tpl.isDefault ? '<span class="pill pill-neutral" style="font-size:0.66rem;padding:1px 6px;">افتراضي</span>' : ''}
          </div>
          <div class="tpl-snippet">${escapeHtml(tpl.content.replace(/\n+/g, ' '))}</div>
        </div>
        <div class="tpl-actions">
          <label class="tpl-rot-check" title="تضمين القالب في التدوير التلقائي">
            <input type="checkbox" data-tpl-rotate="${escapeHtml(tpl.id)}" ${selectedIds.has(tpl.id) ? 'checked' : ''}>
            <span>تدوير</span>
          </label>
          <button class="mini-btn mini-btn-primary" type="button" data-tpl-load="${escapeHtml(tpl.id)}">تحميل</button>
          <button class="mini-btn mini-btn-danger" type="button" data-tpl-del="${escapeHtml(tpl.id)}" title="حذف القالب">حذف</button>
        </div>
      </div>`
    )
    .join('');
}

function renderBlacklist() {
  const list = state.blacklist || [];
  $('#blacklist-count').textContent = list.length;
  const container = $('#blacklist-list');
  if (list.length === 0) {
    container.innerHTML = '<p class="hint-text">قائمة الاستبعاد فارغة حالياً.</p>';
    return;
  }
  container.innerHTML = list
    .map(
      (b) => `
      <div class="blacklist-item">
        <div style="min-width:0;">
          <div class="mono cell-primary" dir="ltr" style="text-align:right;">+${escapeHtml(b.phone)}</div>
          ${b.note ? `<div class="cell-sub">${escapeHtml(b.note)}</div>` : ''}
        </div>
        <button class="mini-btn mini-btn-danger" type="button" data-bl-del="${escapeHtml(b.phone)}">إزالة</button>
      </div>`
    )
    .join('');
}

function renderHistory() {
  const list = state.history || [];
  $('#history-count').textContent = list.length;
  const container = $('#history-list');
  if (list.length === 0) {
    container.innerHTML = '<p class="hint-text">لا توجد حملات محفوظة في السجل بعد.</p>';
    return;
  }
  container.innerHTML = list
    .map((h) => {
      const dateStr = h.finishedAt
        ? new Date(h.finishedAt).toLocaleString('ar-EG', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '';
      const st = h.stats || {};
      return `
        <div class="history-item">
          <div class="history-head">
            <div>
              <div class="history-name">${escapeHtml(h.name)}</div>
              <div class="history-date">${escapeHtml(dateStr)}${h.attachmentName ? ` · 📎 ${escapeHtml(h.attachmentName)}` : ''}</div>
            </div>
            <div class="row-actions">
              ${h.hasReport ? `<a class="mini-btn mini-btn-primary" href="/api/history/${encodeURIComponent(h.id)}/export" style="text-decoration:none;">Excel</a>` : ''}
              <button class="mini-btn mini-btn-danger" type="button" data-hist-del="${escapeHtml(h.id)}">حذف</button>
            </div>
          </div>
          <div class="history-stats-row">
            <div class="history-pills">
              <span class="pill pill-neutral">إجمالي: ${st.total ?? 0}</span>
              <span class="pill pill-success">مرسل: ${st.sent ?? 0}</span>
              <span class="pill pill-warn">متخطّى: ${st.skipped ?? 0}</span>
              <span class="pill pill-danger">فشل: ${st.failed ?? 0}</span>
            </div>
          </div>
        </div>`;
    })
    .join('');
}

function renderContactsTable() {
  const tbody = $('#contacts-tbody');
  const all = state.recipients;
  $('#contacts-total-count').textContent = all.length;
  $('#badge-contacts').textContent = all.length;
  updateMobileBadges();

  const filtered = all.filter((r) => matchesSearch(r, state.contactsQuery));

  if (filtered.length === 0) {
    const msg =
      all.length === 0
        ? 'القائمة فارغة حالياً. الصق أرقاماً أو اضغط "تحميل بيانات تجريبية".'
        : 'لا توجد نتائج مطابقة للبحث.';
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">${msg}</td></tr>`;
    renderChecklist();
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (r, idx) => `
      <tr>
        <td class="mono" data-label="#" data-hide-mobile="true">${idx + 1}</td>
        <td class="mono" dir="ltr" style="text-align:right;" data-label="الهاتف">+${escapeHtml(r.phone)}</td>
        <td data-label="الاسم">${escapeHtml(r.name || '—')}</td>
        <td data-label="المنتج / الكود">
          <div>${escapeHtml(r.product || '—')}${r.code ? ` · <span class="mono">${escapeHtml(r.code)}</span>` : ''}</div>
        </td>
        <td class="actions-cell">
          <div class="row-actions">
            <button class="mini-btn mini-btn-danger" type="button" data-del-recipient="${escapeHtml(r.id)}">حذف</button>
          </div>
        </td>
      </tr>`
    )
    .join('');

  renderChecklist();
}

function getStatusPillClass(status) {
  switch (status) {
    case 'sent': return 'pill-success';
    case 'failed': return 'pill-danger';
    case 'skipped': return 'pill-warn';
    default: return 'pill-info';
  }
}

function renderQueueTable() {
  const tbody = $('#queue-tbody');
  const all = state.recipients;

  const counts = { all: all.length, pending: 0, sent: 0, skipped: 0, failed: 0 };
  for (const r of all) {
    if (counts[r.status] !== undefined) counts[r.status]++;
  }

  $('#flt-all').textContent = counts.all;
  $('#flt-pending').textContent = counts.pending;
  $('#flt-sent').textContent = counts.sent;
  $('#flt-skipped').textContent = counts.skipped;
  $('#flt-failed').textContent = counts.failed;
  $('#badge-pending').textContent = counts.pending;

  const retryBtn = $('#btn-retry-failed');
  if (retryBtn) {
    $('#retry-failed-count').textContent = counts.failed;
    retryBtn.classList.toggle('hidden', counts.failed === 0);
  }
  updateMobileBadges();

  const filtered = all.filter((r) => {
    if (state.queueFilter !== 'all' && r.status !== state.queueFilter) return false;
    return matchesSearch(r, state.queueQuery);
  });

  if (filtered.length === 0) {
    const emptyMsg =
      all.length === 0
        ? 'لا توجد أرقام في قائمة الانتظار بعد.'
        : 'لا توجد نتائج مطابقة للفلتر أو البحث.';
    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${emptyMsg}</td></tr>`;
    return;
  }

  const currentId = state.campaign?.currentRecipientId;

  tbody.innerHTML = filtered
    .map((r, idx) => {
      const isCurrent = r.id === currentId && state.campaign?.state === 'running';
      const toggleBtn =
        r.status === 'pending'
          ? `<button class="mini-btn" type="button" data-q-skip="${escapeHtml(r.id)}">تخطي</button>`
          : r.status === 'skipped'
          ? `<button class="mini-btn mini-btn-primary" type="button" data-q-restore="${escapeHtml(r.id)}">إرجاع</button>`
          : r.status === 'failed'
          ? `<button class="mini-btn mini-btn-primary" type="button" data-q-restore="${escapeHtml(r.id)}">إعادة محاولة</button>`
          : '';

      return `
        <tr class="${isCurrent ? 'is-current-row' : ''}">
          <td class="mono" data-label="#" data-hide-mobile="true">${idx + 1}</td>
          <td data-label="المستلم">
            <div>
              <div class="cell-primary">${escapeHtml(r.name || 'بدون اسم')}</div>
              <div class="cell-sub mono" dir="ltr" style="text-align:right;">+${escapeHtml(r.phone)}</div>
            </div>
          </td>
          <td data-label="المنتج / الكود">
            <div>${escapeHtml(r.product || '—')}${r.code ? ` · <span class="mono">${escapeHtml(r.code)}</span>` : ''}</div>
            ${r.templateName ? `<div class="cell-sub">قالب: ${escapeHtml(r.templateName)}</div>` : ''}
          </td>
          <td data-label="الحالة">
            <div style="text-align:left;">
              <span class="pill ${getStatusPillClass(r.status)}">${getStatusLabel(r.status)}</span>
              ${r.error ? `<div class="cell-sub" style="color:var(--danger);max-width:200px;">${escapeHtml(r.error)}</div>` : ''}
            </div>
          </td>
          <td class="mono" style="font-size:0.76rem;white-space:nowrap;" data-label="الوقت">${formatTimeShort(r.sentAt)}</td>
          <td class="actions-cell">
            <div class="row-actions">
              <button class="mini-btn" type="button" data-q-copy="${escapeHtml(r.id)}">نسخ</button>
              ${toggleBtn}
              <button class="mini-btn mini-btn-danger" type="button" data-q-block="${escapeHtml(r.phone)}" data-q-block-id="${escapeHtml(r.id)}" title="إضافة لقائمة الاستبعاد">حظر</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

function renderCampaignStatus() {
  const c = state.campaign || {};
  const stats = c.stats || { total: 0, sent: 0, pending: 0, skipped: 0, failed: 0, processed: 0, progressPct: 0, etaSeconds: 0 };

  $('#stat-total').textContent = stats.total;
  $('#stat-sent').textContent = stats.sent;
  $('#stat-pending').textContent = stats.pending;
  $('#stat-skipped').textContent = stats.skipped;
  $('#stat-failed').textContent = stats.failed;
  $('#badge-pending').textContent = stats.pending;
  updateMobileBadges();

  $('#overall-progress-label').textContent = `${stats.progressPct}% (${stats.processed} / ${stats.total})`;
  $('#overall-progress-fill').style.width = `${stats.progressPct}%`;
  updateEtaDisplays();

  const cooldownHint = $('#cooldown-countdown-hint');
  if (cooldownHint) {
    if (state.settings.cooldownEnabled && c.state === 'running' && c.phase !== 'cooldown' && c.phase !== 'scheduled' && c.phase !== 'window_wait') {
      const every = Math.max(1, Number(state.settings.cooldownEvery) || 10);
      const sentSince = Number(c.sentSinceCooldown) || 0;
      const left = Math.max(0, every - sentSince);
      cooldownHint.textContent = `متبقي ${left} رسائل قبل الاستراحة القادمة`;
      cooldownHint.classList.remove('hidden');
    } else {
      cooldownHint.classList.add('hidden');
    }
  }

  const phaseTitles = {
    idle: 'جاهز للتشغيل',
    scheduled: 'مجدول للبدء تلقائياً',
    window_wait: 'بانتظار ساعات الإرسال المسموحة',
    typing: 'جاري محاكاة الكتابة...',
    sending: 'جاري إرسال رسالة...',
    waiting: 'انتظار قبل الرقم التالي',
    cooldown: 'استراحة تلقائية لحماية الرقم',
    paused: 'متوقف مؤقتاً',
    completed: 'اكتمل الإرسال 🎉',
    error: 'توقف لحماية الرقم',
  };
  const pillMap = {
    idle: { cls: 'pill-neutral', txt: 'خامل' },
    scheduled: { cls: 'pill-info', txt: 'مجدول' },
    window_wait: { cls: 'pill-warn', txt: 'خارج الوقت' },
    typing: { cls: 'pill-info', txt: 'يكتب الآن' },
    sending: { cls: 'pill-success', txt: 'إرسال' },
    waiting: { cls: 'pill-info', txt: 'انتظار' },
    cooldown: { cls: 'pill-warn', txt: 'استراحة' },
    paused: { cls: 'pill-warn', txt: 'مؤقت' },
    completed: { cls: 'pill-success', txt: 'مكتمل' },
    error: { cls: 'pill-danger', txt: 'توقف' },
  };

  const p = c.phase || 'idle';
  $('#heading-runner').textContent = phaseTitles[p] || 'جاهز للتشغيل';
  const pm = pillMap[p] || pillMap.idle;
  const pill = $('#runner-phase-pill');
  pill.className = `pill ${pm.cls}`;
  pill.textContent = pm.txt;

  if (c.currentRecipientPhone) {
    const tplTag = c.currentTemplateName ? ` · قالب: ${c.currentTemplateName}` : '';
    $('#runner-current-recipient').textContent = `المستلم الحالي: ${c.currentRecipientName || 'بدون اسم'} (+${c.currentRecipientPhone})${tplTag}`;
  } else {
    $('#runner-current-recipient').textContent = 'المستلم الحالي: —';
  }

  $('#runner-last-event').textContent = c.lastEvent || 'تأكد من ربط واتساب وإضافة الأرقام ثم اضغط "ابدأ الإرسال".';

  const errEl = $('#runner-error-alert');
  if (c.lastError) {
    errEl.textContent = c.lastError;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }

  const secs = Math.max(0, Number(c.countdownSeconds) || 0);
  const total = Math.max(0, Number(c.countdownTotal) || 0);
  $('#countdown-value').textContent = secs >= 3600 ? formatDurationAr(secs) : formatClockTimer(secs);
  $('#countdown-sub').textContent =
    p === 'cooldown'
      ? 'استراحة متبقية'
      : p === 'scheduled'
      ? 'حتى البدء'
      : p === 'window_wait'
      ? 'حتى فتح الإرسال'
      : p === 'typing'
      ? 'يكتب الآن...'
      : p === 'sending'
      ? 'جاري الإرسال'
      : 'ثانية متبقية';

  const ring = $('#ring-progress');
  const pct = total > 0 ? Math.max(0, Math.min(1, secs / total)) : 0;
  ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - pct));
  ring.classList.toggle('is-cooldown', p === 'cooldown' || p === 'window_wait');

  $('#timer-progress-title').textContent =
    p === 'cooldown'
      ? 'تقدم الاستراحة التلقائية'
      : p === 'scheduled'
      ? 'تقدم انتظار الموعد المجدول'
      : p === 'window_wait'
      ? 'تقدم انتظار ساعات العمل'
      : 'تقدم العداد الحالي';
  const elapsedPct = total > 0 ? Math.round(((total - secs) / total) * 100) : 0;
  $('#timer-progress-fill').style.width = `${total > 0 ? elapsedPct : 0}%`;

  const isRunning = c.state === 'running';
  const isPaused = c.state === 'paused';
  $('#btn-run-start').classList.toggle('hidden', isRunning || isPaused);
  $('#btn-run-pause').classList.toggle('hidden', !isRunning);
  $('#btn-run-resume').classList.toggle('hidden', !isPaused);

  renderChecklist();
}

function renderImportReport(report) {
  const wrap = $('#import-report');
  wrap.classList.remove('hidden');
  $('#imp-valid').textContent = report.stats.validCount;
  $('#imp-dup').textContent = report.stats.duplicateCount;
  $('#imp-invalid').textContent = report.stats.invalidCount;
  $('#imp-blacklisted').textContent = report.stats.blacklistedCount || 0;
  $('#imp-header-note').classList.toggle('hidden', !report.headerSkipped);

  const detailsBox = $('#imp-details');
  const detailsBody = $('#imp-details-body');
  const lines = [];

  for (const b of report.blacklisted || []) {
    lines.push(`<div>🚫 مستبعد (سطر ${b.line}): <span class="mono" dir="ltr">+${escapeHtml(b.phone)}</span> ${escapeHtml(b.name || '')}</div>`);
  }
  for (const d of report.duplicates || []) {
    lines.push(`<div>⚠️ مكرر (سطر ${d.line}): <span class="mono" dir="ltr">+${escapeHtml(d.phone)}</span> ${escapeHtml(d.name || '')}</div>`);
  }
  for (const inv of report.invalid || []) {
    lines.push(`<div>✕ غير صالح (سطر ${inv.line}): <span class="mono" dir="ltr">${escapeHtml(inv.raw)}</span> — ${escapeHtml(inv.reason)}</div>`);
  }

  if (lines.length > 0) {
    detailsBody.innerHTML = lines.join('');
    detailsBox.classList.remove('hidden');
  } else {
    detailsBox.classList.add('hidden');
  }
}

/* ================= SSE Real-Time Sync ================= */

function connectSSE() {
  if (state.sse) state.sse.close();
  const es = new EventSource('/api/events');
  state.sse = es;

  es.onopen = () => {
    $('#sse-status-text').textContent = 'متصل لحظياً ✓';
  };
  es.onerror = () => {
    $('#sse-status-text').textContent = 'إعادة الاتصال...';
  };

  es.addEventListener('init', (ev) => {
    const data = JSON.parse(ev.data);
    state.whatsapp = data.whatsapp || state.whatsapp;
    state.campaign = data.campaign || state.campaign;
    state.settings = { ...state.settings, ...(data.settings || {}) };
    state.templates = data.templates || [];
    state.recipients = data.recipients || [];
    state.blacklist = data.blacklist || [];
    state.history = data.history || [];
    renderWhatsAppState();
    renderSettingsControls();
    renderTemplates();
    renderBlacklist();
    renderHistory();
    renderContactsTable();
    renderQueueTable();
    renderCampaignStatus();
    refreshPreview();
  });

  es.addEventListener('whatsapp', (ev) => {
    const prev = state.whatsapp?.status;
    state.whatsapp = JSON.parse(ev.data);
    renderWhatsAppState();
    if (prev !== 'connected' && state.whatsapp.status === 'connected') {
      toast('تم ربط حساب واتساب بنجاح! 🎉', 'success');
      sound.play('completed');
    }
  });

  es.addEventListener('campaign', (ev) => {
    const payload = JSON.parse(ev.data);
    state.campaign = payload.campaign || state.campaign;
    renderCampaignStatus();
    renderQueueTable();
    if (payload.soundEvent) sound.play(payload.soundEvent);
  });

  es.addEventListener('recipients', (ev) => {
    const payload = JSON.parse(ev.data);
    state.recipients = payload.recipients || [];
    renderContactsTable();
    renderQueueTable();
    updateEtaDisplays();
  });

  es.addEventListener('templates', (ev) => {
    const payload = JSON.parse(ev.data);
    state.templates = payload.templates || [];
    renderTemplates();
  });

  es.addEventListener('blacklist', (ev) => {
    const payload = JSON.parse(ev.data);
    state.blacklist = payload.blacklist || [];
    renderBlacklist();
  });

  es.addEventListener('history', (ev) => {
    const payload = JSON.parse(ev.data);
    state.history = payload.history || [];
    renderHistory();
  });

  es.addEventListener('settings', (ev) => {
    const s = JSON.parse(ev.data);
    state.settings = { ...state.settings, ...s };
    renderSettingsControls();
    renderTemplates();
  });
}

/* ================= Event Handlers ================= */

function bindEvents() {
  $$('[data-tab]').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $$('[data-goto]').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.goto)));
  $('#header-wa-status').addEventListener('click', () => switchTab('connect'));

  $('#m-comp-edit').addEventListener('click', () => setComposerMobileView('edit'));
  $('#m-comp-preview').addEventListener('click', () => setComposerMobileView('preview'));

  $('#btn-theme-toggle').addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    applyTheme(isDark ? 'light' : 'dark');
  });

  $('#btn-dismiss-banner').addEventListener('click', () => $('#safety-banner').classList.add('hidden'));

  $('#btn-sound-quick').addEventListener('click', () => {
    const next = !state.settings.soundEnabled;
    saveSettingsDebounced({ soundEnabled: next });
    renderSettingsControls();
    toast(next ? 'تم تفعيل التنبيه الصوتي' : 'تم كتم التنبيه الصوتي', 'default', 1800);
  });

  // WhatsApp connection
  $('#mode-btn-qr').addEventListener('click', () => setLinkMode('qr'));
  $('#mode-btn-pairing').addEventListener('click', () => setLinkMode('pairing'));

  $('#btn-start-qr').addEventListener('click', async () => {
    try {
      await api('/api/whatsapp/connect', { method: 'POST', body: JSON.stringify({ mode: 'qr', fresh: true }) });
      toast('جاري توليد رمز QR...', 'default', 2000);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#btn-start-pairing').addEventListener('click', async () => {
    const phone = $('#pairing-phone-input').value.trim();
    if (!phone) {
      toast('يرجى إدخال رقم واتساب أولاً', 'warn');
      $('#pairing-phone-input').focus();
      return;
    }
    try {
      await api('/api/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify({ mode: 'pairing', phone, countryCode: getEffectiveCountryCode(), fresh: true }),
      });
      toast('جاري طلب كود الاقتران من واتساب...', 'default', 2500);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#btn-copy-pairing').addEventListener('click', () => {
    copyText($('#pairing-code-text').textContent.replace('-', '').trim(), 'تم نسخ كود الاقتران');
  });
  $('#btn-cancel-link').addEventListener('click', async () => {
    try { await api('/api/whatsapp/cancel', { method: 'POST' }); } catch (err) { toast(err.message, 'error'); }
  });
  $('#btn-wa-reconnect').addEventListener('click', async () => {
    try {
      await api('/api/whatsapp/connect', { method: 'POST', body: JSON.stringify({ mode: 'qr', fresh: false }) });
      toast('جاري إعادة الاتصال...', 'default', 2000);
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#btn-wa-logout').addEventListener('click', async () => {
    if (!confirm('هل تريد تسجيل الخروج من حساب واتساب وحذف الجلسة المحفوظة؟')) return;
    try {
      await api('/api/whatsapp/logout', { method: 'POST' });
      toast('تم تسجيل الخروج بنجاح', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  // Country code
  $('#country-code-select').addEventListener('change', () => {
    const isCustom = $('#country-code-select').value === 'custom';
    $('#custom-cc-wrap').classList.toggle('hidden', !isCustom);
    const cc = getEffectiveCountryCode();
    $('#pairing-cc-hint').textContent = `+${cc}`;
    saveSettingsDebounced({ countryCode: cc });
  });
  $('#custom-cc-input').addEventListener('input', () => {
    const cc = getEffectiveCountryCode();
    $('#pairing-cc-hint').textContent = `+${cc}`;
    saveSettingsDebounced({ countryCode: cc });
  });

  // Quick single-contact add
  $('#btn-quick-add').addEventListener('click', async () => {
    const phone = $('#qa-phone').value.trim();
    if (!phone) {
      toast('أدخل رقم الهاتف أولاً', 'warn');
      $('#qa-phone').focus();
      return;
    }
    try {
      const data = await api('/api/recipients/add-one', {
        method: 'POST',
        body: JSON.stringify({
          phone,
          name: $('#qa-name').value.trim(),
          product: $('#qa-product').value.trim(),
          code: $('#qa-code').value.trim(),
          countryCode: getEffectiveCountryCode(),
        }),
      });
      state.recipients = data.recipients || state.recipients;
      state.campaign = data.campaign || state.campaign;
      $('#qa-phone').value = '';
      $('#qa-name').value = '';
      $('#qa-product').value = '';
      $('#qa-code').value = '';
      renderContactsTable();
      renderQueueTable();
      renderCampaignStatus();
      toast('تمت إضافة الرقم للقائمة ✅', 'success', 2000);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Blacklist add / remove
  $('#btn-blacklist-add').addEventListener('click', async () => {
    const phone = $('#blacklist-phone-input').value.trim();
    const note = $('#blacklist-note-input').value.trim();
    if (!phone) {
      toast('أدخل الرقم المراد استبعاده', 'warn');
      return;
    }
    try {
      const res = await api('/api/blacklist', {
        method: 'POST',
        body: JSON.stringify({ phone, note, countryCode: getEffectiveCountryCode() }),
      });
      state.blacklist = res.blacklist || [];
      $('#blacklist-phone-input').value = '';
      $('#blacklist-note-input').value = '';
      renderBlacklist();
      toast(res.added > 0 ? 'تمت إضافة الرقم لقائمة الاستبعاد 🚫' : 'الرقم موجود بالفعل في الاستبعاد', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#blacklist-list').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-bl-del]');
    if (!btn) return;
    try {
      await api(`/api/blacklist/${encodeURIComponent(btn.dataset.blDel)}`, { method: 'DELETE' });
      toast('تمت إزالة الرقم من الاستبعاد', 'default', 1800);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Search inputs
  $('#contacts-search').addEventListener('input', (ev) => {
    state.contactsQuery = ev.target.value;
    renderContactsTable();
  });
  $('#queue-search').addEventListener('input', (ev) => {
    state.queueQuery = ev.target.value;
    renderQueueTable();
  });

  $('#btn-load-sample').addEventListener('click', () => {
    $('#contacts-textarea').value = SAMPLE_DATA_TEXT;
    toast('تم تحميل بيانات تجريبية', 'default', 2500);
  });

  async function importContacts(replace) {
    const rawText = $('#contacts-textarea').value;
    if (!rawText.trim()) {
      toast('الصق الأرقام أو استورد ملف CSV أولاً', 'warn');
      return;
    }
    try {
      const data = await api('/api/recipients/import', {
        method: 'POST',
        body: JSON.stringify({ rawText, countryCode: getEffectiveCountryCode(), replace }),
      });
      state.recipients = data.recipients || [];
      state.campaign = data.campaign || state.campaign;
      renderImportReport(data.report);
      renderContactsTable();
      renderQueueTable();
      renderCampaignStatus();
      refreshPreview();
      toast(`تم إضافة ${data.report.stats.validCount} رقم صالح بنجاح`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  $('#btn-parse-add').addEventListener('click', () => importContacts(false));
  $('#btn-parse-replace').addEventListener('click', () => importContacts(true));

  $('#csv-file-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      $('#contacts-textarea').value = text;
      await importContacts(false);
    } catch (err) {
      toast(`تعذر قراءة الملف: ${err.message}`, 'error');
    } finally {
      ev.target.value = '';
    }
  });

  $('#btn-clear-contacts').addEventListener('click', async () => {
    if (state.recipients.length === 0) return;
    if (!confirm('هل تريد مسح جميع الأرقام من القائمة الحالية؟')) return;
    try {
      await api('/api/recipients', { method: 'DELETE' });
      $('#import-report').classList.add('hidden');
      toast('تم مسح القائمة', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#contacts-tbody').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-del-recipient]');
    if (!btn) return;
    try {
      await api(`/api/recipients/${encodeURIComponent(btn.dataset.delRecipient)}`, { method: 'DELETE' });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  const downloadReport = () => {
    if (state.recipients.length === 0) {
      toast('القائمة فارغة، لا يوجد تقرير لتصديره', 'warn');
      return;
    }
    window.location.href = '/api/recipients/export';
    toast('جاري تحميل تقرير Excel (UTF-8 BOM)...', 'success', 2200);
  };
  $('#btn-export-csv-contacts').addEventListener('click', downloadReport);
  $('#btn-export-report').addEventListener('click', downloadReport);

  // Composer
  const editor = $('#message-editor');
  editor.addEventListener('input', () => {
    updateCharCounter();
    refreshPreview();
    state.settings.currentTemplate = editor.value;
    setAutosaveLabel('جاري الحفظ...');
    if (state.templateSaveTimer) clearTimeout(state.templateSaveTimer);
    state.templateSaveTimer = setTimeout(() => {
      saveSettingsDebounced({ currentTemplate: editor.value }, true);
    }, 350);
  });

  $$('[data-wrap]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const marker = btn.dataset.wrap;
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      const selected = editor.value.slice(start, end) || 'نص';
      editor.setRangeText(`${marker}${selected}${marker}`, start, end, 'select');
      editor.focus();
      editor.dispatchEvent(new Event('input'));
    });
  });

  $$('[data-insert]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.setRangeText(btn.dataset.insert, start, end, 'end');
      editor.focus();
      editor.dispatchEvent(new Event('input'));
    });
  });

  // Media attachment upload / remove
  $('#media-file-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      toast('الحد الأقصى لحجم الملف هو 15 ميجابايت', 'error');
      ev.target.value = '';
      return;
    }
    try {
      toast('جاري رفع المرفق...', 'default', 1800);
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('تعذر قراءة الملف'));
        reader.readAsDataURL(file);
      });
      const res = await api('/api/media/upload', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, mimeType: file.type, dataUrl }),
      });
      state.settings = res.settings || state.settings;
      renderAttachment();
      refreshPreview();
      toast('تم إرفاق الملف بنجاح 📎', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      ev.target.value = '';
    }
  });

  $('#btn-remove-media').addEventListener('click', async () => {
    try {
      const res = await api('/api/media', { method: 'DELETE' });
      state.settings = res.settings || state.settings;
      renderAttachment();
      refreshPreview();
      toast('تم حذف المرفق', 'default', 1800);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('#btn-regen-preview').addEventListener('click', () => refreshPreview());
  $('#btn-copy-preview').addEventListener('click', () => {
    if (!state.previewSampleText) {
      toast('لا يوجد نص معاينة لنسخه', 'warn');
      return;
    }
    copyText(state.previewSampleText, 'تم نسخ نص المعاينة');
  });

  $('#btn-test-send').addEventListener('click', async () => {
    const phone = $('#test-send-phone').value.trim();
    const text = editor.value.trim();
    if (!text && !state.settings.attachment) {
      toast('اكتب نص الرسالة أو ارفع مرفقاً أولاً', 'warn');
      return;
    }
    const btn = $('#btn-test-send');
    btn.disabled = true;
    try {
      const res = await api('/api/whatsapp/test-send', {
        method: 'POST',
        body: JSON.stringify({ phone, countryCode: getEffectiveCountryCode(), text }),
      });
      toast(`تم إرسال التجربة إلى +${res.phone} ✅`, 'success', 3200);
    } catch (err) {
      toast(err.message, 'error', 4000);
      if (/ربط حساب واتساب/.test(err.message)) switchTab('connect');
    } finally {
      btn.disabled = false;
    }
  });

  // Templates & Multi-Template Rotation
  $('#rotation-enabled').addEventListener('change', (ev) => {
    saveSettingsDebounced({ rotationEnabled: ev.target.checked });
    if (ev.target.checked && (state.settings.rotationTemplateIds || []).length === 0) {
      toast('فعّل علامة "تدوير" بجانب قالبين أو أكثر بالأسفل', 'warn', 3200);
    }
  });

  $('#btn-save-template').addEventListener('click', async () => {
    const name = $('#template-name-input').value.trim();
    const content = editor.value.trim();
    if (!name) { toast('اكتب اسماً للقالب أولاً', 'warn'); $('#template-name-input').focus(); return; }
    if (!content) { toast('نص الرسالة فارغ', 'warn'); return; }
    try {
      await api('/api/templates', { method: 'POST', body: JSON.stringify({ name, content }) });
      $('#template-name-input').value = '';
      toast('تم حفظ القالب في المكتبة', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#templates-list').addEventListener('click', async (ev) => {
    const rotInput = ev.target.closest('[data-tpl-rotate]');
    if (rotInput) {
      const id = rotInput.dataset.tplRotate;
      const set = new Set(state.settings.rotationTemplateIds || []);
      if (rotInput.checked) set.add(id);
      else set.delete(id);
      const ids = [...set];
      state.settings.rotationTemplateIds = ids;
      $('#rotation-count').textContent = ids.length;
      saveSettingsDebounced({ rotationTemplateIds: ids });
      return;
    }

    const loadBtn = ev.target.closest('[data-tpl-load]');
    if (loadBtn) {
      const tpl = state.templates.find((t) => t.id === loadBtn.dataset.tplLoad);
      if (!tpl) return;
      editor.value = tpl.content;
      editor.dispatchEvent(new Event('input'));
      toast(`تم تحميل قالب "${tpl.name}"`, 'success', 2000);
      return;
    }

    const delBtn = ev.target.closest('[data-tpl-del]');
    if (delBtn) {
      if (!confirm('هل تريد حذف هذا القالب؟')) return;
      try {
        await api(`/api/templates/${encodeURIComponent(delBtn.dataset.tplDel)}`, { method: 'DELETE' });
        toast('تم حذف القالب', 'default', 2000);
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  // Timing & Anti-ban Controls
  $('#delay-mode-fixed').addEventListener('click', () => { saveSettingsDebounced({ delayMode: 'fixed' }); renderSettingsControls(); });
  $('#delay-mode-random').addEventListener('click', () => { saveSettingsDebounced({ delayMode: 'random' }); renderSettingsControls(); });

  $('#fixed-delay-range').addEventListener('input', (ev) => {
    const val = Number(ev.target.value) || 10;
    $('#fixed-delay-input').value = val;
    saveSettingsDebounced({ fixedDelay: val, delayMode: 'fixed' });
  });
  $('#fixed-delay-input').addEventListener('change', (ev) => {
    const val = Math.max(1, Number(ev.target.value) || 10);
    $('#fixed-delay-range').value = Math.min(180, val);
    saveSettingsDebounced({ fixedDelay: val, delayMode: 'fixed' });
  });
  $$('[data-fixed]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.fixed);
      $('#fixed-delay-input').value = val;
      $('#fixed-delay-range').value = Math.min(180, val);
      saveSettingsDebounced({ fixedDelay: val, delayMode: 'fixed' });
      renderSettingsControls();
    });
  });

  $('#min-delay-input').addEventListener('change', (ev) => {
    const min = Math.max(1, Number(ev.target.value) || 5);
    const max = Math.max(min, Number($('#max-delay-input').value) || 20);
    $('#max-delay-input').value = max;
    saveSettingsDebounced({ minDelay: min, maxDelay: max, delayMode: 'random' });
  });
  $('#max-delay-input').addEventListener('change', (ev) => {
    const max = Math.max(1, Number(ev.target.value) || 20);
    const min = Math.min(max, Math.max(1, Number($('#min-delay-input').value) || 5));
    $('#min-delay-input').value = min;
    saveSettingsDebounced({ minDelay: min, maxDelay: max, delayMode: 'random' });
  });
  $$('[data-rand]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [min, max] = btn.dataset.rand.split(',').map(Number);
      $('#min-delay-input').value = min;
      $('#max-delay-input').value = max;
      saveSettingsDebounced({ minDelay: min, maxDelay: max, delayMode: 'random' });
      renderSettingsControls();
    });
  });

  $('#cooldown-enabled').addEventListener('change', (ev) => saveSettingsDebounced({ cooldownEnabled: ev.target.checked }));
  $('#cooldown-every-input').addEventListener('change', (ev) => saveSettingsDebounced({ cooldownEvery: Math.max(1, Number(ev.target.value) || 10) }));
  $('#cooldown-duration-input').addEventListener('change', (ev) => saveSettingsDebounced({ cooldownDuration: Math.max(5, Number(ev.target.value) || 120) }));
  $$('[data-cooldown]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [every, dur] = btn.dataset.cooldown.split(',').map(Number);
      $('#cooldown-enabled').checked = true;
      $('#cooldown-every-input').value = every;
      $('#cooldown-duration-input').value = dur;
      saveSettingsDebounced({ cooldownEnabled: true, cooldownEvery: every, cooldownDuration: dur });
    });
  });

  $('#sound-enabled').addEventListener('change', (ev) => { saveSettingsDebounced({ soundEnabled: ev.target.checked }); renderSettingsControls(); });
  $('#check-wa-exists').addEventListener('change', (ev) => saveSettingsDebounced({ checkOnWhatsApp: ev.target.checked }));
  $('#btn-test-sound').addEventListener('click', () => sound.play('completed', true));

  // v3 settings: typing, auto-pause, allowed hours, schedule
  $('#typing-enabled').addEventListener('change', (ev) => saveSettingsDebounced({ typingEnabled: ev.target.checked }));
  $('#typing-min-input').addEventListener('change', (ev) => {
    const min = Math.max(1, Math.min(30, Number(ev.target.value) || 2));
    const max = Math.max(min, Number($('#typing-max-input').value) || 5);
    $('#typing-max-input').value = max;
    saveSettingsDebounced({ typingMin: min, typingMax: max });
  });
  $('#typing-max-input').addEventListener('change', (ev) => {
    const max = Math.max(1, Math.min(30, Number(ev.target.value) || 5));
    const min = Math.min(max, Math.max(1, Number($('#typing-min-input').value) || 2));
    $('#typing-min-input').value = min;
    saveSettingsDebounced({ typingMin: min, typingMax: max });
  });

  $('#autopause-enabled').addEventListener('change', (ev) => saveSettingsDebounced({ autoPauseEnabled: ev.target.checked }));
  $('#autopause-threshold-input').addEventListener('change', (ev) => {
    saveSettingsDebounced({ autoPauseThreshold: Math.max(1, Math.min(50, Number(ev.target.value) || 4)) });
  });

  $('#allowed-hours-enabled').addEventListener('change', (ev) => saveSettingsDebounced({ allowedHoursEnabled: ev.target.checked }));
  $('#allowed-start-input').addEventListener('change', (ev) => {
    saveSettingsDebounced({ allowedStartHour: Math.max(0, Math.min(23, Number(ev.target.value) || 0)) });
  });
  $('#allowed-end-input').addEventListener('change', (ev) => {
    saveSettingsDebounced({ allowedEndHour: Math.max(0, Math.min(23, Number(ev.target.value) || 0)) });
  });

  $('#schedule-start-input').addEventListener('change', (ev) => {
    const val = ev.target.value;
    if (!val) {
      saveSettingsDebounced({ scheduledStartAt: null });
      return;
    }
    const iso = new Date(val).toISOString();
    saveSettingsDebounced({ scheduledStartAt: iso });
    toast('تم حفظ موعد البدء المجدول ⏰', 'success', 2200);
  });
  $('#btn-clear-schedule').addEventListener('click', () => {
    $('#schedule-start-input').value = '';
    saveSettingsDebounced({ scheduledStartAt: null });
    toast('تم مسح الموعد المجدول', 'default', 1800);
  });

  // Runner Controls
  $('#btn-run-start').addEventListener('click', async () => {
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ currentTemplate: $('#message-editor').value }) });
      await api('/api/campaign/start', { method: 'POST' });
      toast('تم بدء التشغيل بنجاح!', 'success', 2200);
    } catch (err) {
      toast(err.message, 'error', 4000);
      if (/ربط حساب واتساب/.test(err.message)) switchTab('connect');
    }
  });
  $('#btn-run-pause').addEventListener('click', async () => { try { await api('/api/campaign/pause', { method: 'POST' }); } catch (err) { toast(err.message, 'error'); } });
  $('#btn-run-resume').addEventListener('click', async () => { try { await api('/api/campaign/resume', { method: 'POST' }); } catch (err) { toast(err.message, 'error'); } });
  $('#btn-run-skip').addEventListener('click', async () => { try { await api('/api/campaign/skip', { method: 'POST' }); } catch (err) { toast(err.message, 'error'); } });
  $('#btn-run-reset').addEventListener('click', async () => {
    if (state.recipients.length === 0) return;
    if (!confirm('هل تريد إعادة ضبط حالة جميع الأرقام إلى "في الانتظار"؟')) return;
    try {
      await api('/api/campaign/reset', { method: 'POST' });
      toast('تمت إعادة ضبط القائمة بنجاح', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#btn-retry-failed').addEventListener('click', async () => {
    try {
      const res = await api('/api/recipients/retry-failed', { method: 'POST' });
      toast(`تمت إعادة ${res.count} رقم فاشل إلى قائمة الانتظار`, 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  // Queue filters & row actions
  $$('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.queueFilter = chip.dataset.filter;
      $$('[data-filter]').forEach((c) => c.classList.toggle('active', c === chip));
      renderQueueTable();
    });
  });

  $('#queue-tbody').addEventListener('click', async (ev) => {
    const copyBtn = ev.target.closest('[data-q-copy]');
    if (copyBtn) {
      const r = state.recipients.find((x) => x.id === copyBtn.dataset.qCopy);
      if (!r) return;
      copyText(r.renderedMessage || renderMessageClient($('#message-editor').value || '', r), 'تم نسخ نص الرسالة');
      return;
    }

    const skipBtn = ev.target.closest('[data-q-skip]');
    if (skipBtn) {
      try {
        await api(`/api/recipients/${encodeURIComponent(skipBtn.dataset.qSkip)}`, { method: 'PATCH', body: JSON.stringify({ status: 'skipped' }) });
      } catch (err) { toast(err.message, 'error'); }
      return;
    }

    const restoreBtn = ev.target.closest('[data-q-restore]');
    if (restoreBtn) {
      try {
        await api(`/api/recipients/${encodeURIComponent(restoreBtn.dataset.qRestore)}`, { method: 'PATCH', body: JSON.stringify({ status: 'pending' }) });
        toast('تمت إعادة الرقم إلى قائمة الانتظار', 'success', 1800);
      } catch (err) { toast(err.message, 'error'); }
      return;
    }

    const blockBtn = ev.target.closest('[data-q-block]');
    if (blockBtn) {
      const phone = blockBtn.dataset.qBlock;
      const rid = blockBtn.dataset.qBlockId;
      if (!confirm(`إضافة الرقم +${phone} إلى قائمة الاستبعاد وتخطّيه؟`)) return;
      try {
        await api('/api/blacklist', { method: 'POST', body: JSON.stringify({ phone, note: 'حظر من قائمة الانتظار' }) });
        await api(`/api/recipients/${encodeURIComponent(rid)}`, { method: 'PATCH', body: JSON.stringify({ status: 'skipped' }) });
        toast('تم حظر الرقم وإضافته لقائمة الاستبعاد 🚫', 'success');
      } catch (err) { toast(err.message, 'error'); }
    }
  });

  // Campaign History save / delete
  $('#btn-save-history').addEventListener('click', async () => {
    const name = $('#history-name-input').value.trim();
    try {
      await api('/api/history', { method: 'POST', body: JSON.stringify({ name }) });
      $('#history-name-input').value = '';
      toast('تم حفظ نسخة الحملة في السجل 📊', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  $('#history-list').addEventListener('click', async (ev) => {
    const delBtn = ev.target.closest('[data-hist-del]');
    if (!delBtn) return;
    if (!confirm('حذف هذه الحملة من السجل؟')) return;
    try {
      await api(`/api/history/${encodeURIComponent(delBtn.dataset.histDel)}`, { method: 'DELETE' });
      toast('تم حذف السجل', 'default', 1800);
    } catch (err) { toast(err.message, 'error'); }
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    $('#btn-install-pwa').classList.remove('hidden');
  });
  $('#btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredPrompt) return;
    state.deferredPrompt.prompt();
    await state.deferredPrompt.userChoice;
    state.deferredPrompt = null;
    $('#btn-install-pwa').classList.add('hidden');
  });
}

/* ================= Bootstrap ================= */

async function init() {
  initThemeIcon();
  bindEvents();
  setLinkMode('pairing');
  setComposerMobileView('edit');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  try {
    const data = await api('/api/state');
    state.whatsapp = data.whatsapp || state.whatsapp;
    state.campaign = data.campaign || state.campaign;
    state.settings = { ...state.settings, ...(data.settings || {}) };
    state.templates = data.templates || [];
    state.recipients = data.recipients || [];
    state.blacklist = data.blacklist || [];
    state.history = data.history || [];
    renderWhatsAppState();
    renderSettingsControls();
    renderTemplates();
    renderBlacklist();
    renderHistory();
    renderContactsTable();
    renderQueueTable();
    renderCampaignStatus();
    refreshPreview();
  } catch {
    toast('تعذر تحميل البيانات الأولية من الخادم', 'error');
  }

  connectSSE();
}

init();
