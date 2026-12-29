import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, UPLOADS_DIR } from './lib/store.js';
import { WhatsAppManager } from './lib/whatsapp.js';
import { CampaignEngine } from './lib/campaign.js';
import {
  COUNTRY_CODES,
  cleanPhoneNumber,
  generateReportCsv,
  parseContactsInput,
  renderMessageTemplate,
} from './lib/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.use(express.json({ limit: '25mb' }));

// Initialize core modules
const store = new Store();
const whatsapp = new WhatsAppManager();
const campaign = new CampaignEngine(store, whatsapp);

// SSE Clients
const sseClients = new Set();

function broadcast(event, payload) {
  const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

whatsapp.on('state', (state) => broadcast('whatsapp', state));
campaign.on('status', (payload) => broadcast('campaign', payload));
campaign.on('recipients', (recipients) => broadcast('recipients', { recipients }));
campaign.on('history', (history) => broadcast('history', { history }));

// Keep SSE alive behind reverse proxies
setInterval(() => {
  if (sseClients.size === 0) return;
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 20_000).unref();

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    whatsappStatus: whatsapp.status,
    campaignState: campaign.state,
    uptime: Math.round(process.uptime()),
  });
});

// Initial bootstrap state
app.get('/api/state', (req, res) => {
  res.json({
    whatsapp: whatsapp.getState(),
    campaign: campaign.getStatus(),
    settings: store.getSettings(),
    templates: store.getTemplates(),
    recipients: store.getRecipients(),
    blacklist: store.getBlacklist(),
    history: store.getHistory(),
    countryCodes: COUNTRY_CODES,
  });
});

// Real-time Server-Sent Events stream
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  sseClients.add(res);

  res.write(
    `event: init\ndata: ${JSON.stringify({
      whatsapp: whatsapp.getState(),
      campaign: campaign.getStatus(),
      settings: store.getSettings(),
      templates: store.getTemplates(),
      recipients: store.getRecipients(),
      blacklist: store.getBlacklist(),
      history: store.getHistory(),
    })}\n\n`
  );

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// ---------------- WhatsApp Connection APIs ----------------

app.post('/api/whatsapp/connect', async (req, res) => {
  try {
    const { mode = 'qr', phone = '', countryCode, fresh = false } = req.body || {};
    const cc = countryCode || store.getSettings().countryCode || '20';
    await whatsapp.connect({ mode, phone, defaultCountryCode: cc, fresh: Boolean(fresh) });
    res.json({ ok: true, whatsapp: whatsapp.getState() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'تعذر بدء الربط' });
  }
});

app.post('/api/whatsapp/cancel', async (req, res) => {
  try {
    await whatsapp.cancelPending();
    res.json({ ok: true, whatsapp: whatsapp.getState() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/whatsapp/logout', async (req, res) => {
  try {
    if (campaign.state === 'running') campaign.stop();
    await whatsapp.logout();
    res.json({ ok: true, whatsapp: whatsapp.getState() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'تعذر تسجيل الخروج' });
  }
});

app.post('/api/whatsapp/test-send', async (req, res) => {
  try {
    const { phone = '', countryCode, text = '' } = req.body || {};
    if (whatsapp.status !== 'connected') {
      return res.status(400).json({ ok: false, error: 'يرجى ربط حساب واتساب أولاً لإرسال رسالة تجريبية' });
    }
    const cc = countryCode || store.getSettings().countryCode || '20';
    const parsed = cleanPhoneNumber(phone || whatsapp.user?.phone || '', cc);
    if (!parsed.valid) {
      return res.status(400).json({ ok: false, error: `رقم التجربة غير صالح: ${parsed.reason}` });
    }
    const sampleContact = store.getRecipients()[0] || {
      phone: parsed.phone,
      name: 'أحمد محمد',
      product: 'باقة العناية المتكاملة',
      code: 'SAVE15',
    };
    const attachment = store.getAttachment();
    const template = String(text || store.getSettings().currentTemplate || '').trim();
    if (!template && !attachment) {
      return res.status(400).json({ ok: false, error: 'اكتب نص الرسالة أو ارفع مرفقاً أولاً' });
    }
    const message = renderMessageTemplate(template, sampleContact);
    await whatsapp.sendTextMessage(parsed.phone, message, { checkExists: false, attachment });
    res.json({ ok: true, phone: parsed.phone, message });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'فشل إرسال الرسالة التجريبية' });
  }
});

// ---------------- Media Attachment APIs ----------------

app.post('/api/media/upload', (req, res) => {
  try {
    const { filename = 'file', mimeType = '', dataUrl = '' } = req.body || {};
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.includes('base64,')) {
      return res.status(400).json({ ok: false, error: 'صيغة الملف غير صالحة' });
    }
    const [header, b64] = dataUrl.split('base64,');
    const detectedMime = mimeType || header.match(/^data:([^;]+);/)?.[1] || 'application/octet-stream';
    const isImage = detectedMime.startsWith('image/');
    const isPdf = detectedMime === 'application/pdf';
    if (!isImage && !isPdf) {
      return res.status(400).json({ ok: false, error: 'الأنواع المدعومة حالياً: الصور (JPG/PNG/WEBP) أو ملفات PDF' });
    }

    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length > 15 * 1024 * 1024) {
      return res.status(400).json({ ok: false, error: 'الحد الأقصى لحجم الملف هو 15 ميجابايت' });
    }

    if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const ext = path.extname(String(filename)).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 8) || (isImage ? '.jpg' : '.pdf');
    const id = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const storedName = `${id}${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, storedName), buffer);

    const meta = store.setAttachment({
      id,
      filename: String(filename).slice(0, 120),
      storedName,
      mimeType: detectedMime,
      size: buffer.length,
      kind: isImage ? 'image' : 'document',
      uploadedAt: new Date().toISOString(),
    });
    broadcast('settings', store.getSettings());
    res.json({ ok: true, attachment: meta, settings: store.getSettings() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'تعذر رفع المرفق' });
  }
});

app.get('/api/media/:id', (req, res) => {
  const att = store.getAttachment();
  if (!att || att.id !== req.params.id) {
    return res.status(404).send('Not found');
  }
  res.setHeader('Content-Type', att.mimeType || 'application/octet-stream');
  res.sendFile(att.fullPath);
});

app.delete('/api/media', (req, res) => {
  store.clearAttachment();
  broadcast('settings', store.getSettings());
  res.json({ ok: true, settings: store.getSettings() });
});

// ---------------- Settings & Templates APIs ----------------

app.put('/api/settings', (req, res) => {
  try {
    const settings = store.updateSettings(req.body || {});
    broadcast('settings', settings);
    broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
    res.json({ ok: true, settings, campaign: campaign.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/templates', (req, res) => {
  try {
    const { name, content } = req.body || {};
    const template = store.addTemplate(name, content);
    const templates = store.getTemplates();
    broadcast('templates', { templates });
    res.json({ ok: true, template, templates });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/templates/:id', (req, res) => {
  const deleted = store.deleteTemplate(req.params.id);
  if (!deleted) return res.status(404).json({ ok: false, error: 'القالب غير موجود' });
  const templates = store.getTemplates();
  broadcast('templates', { templates });
  broadcast('settings', store.getSettings());
  res.json({ ok: true, templates, settings: store.getSettings() });
});

app.post('/api/preview', (req, res) => {
  const { template = '', contact = {} } = req.body || {};
  const rendered = renderMessageTemplate(template, contact);
  res.json({ ok: true, rendered });
});

// ---------------- Blacklist APIs ----------------

app.get('/api/blacklist', (req, res) => {
  res.json({ ok: true, blacklist: store.getBlacklist() });
});

app.post('/api/blacklist', (req, res) => {
  try {
    const { rawText = '', phone = '', note = '', countryCode } = req.body || {};
    const cc = countryCode || store.getSettings().countryCode || '20';
    const text = String(rawText || phone || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'أدخل رقماً واحداً على الأقل' });

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const entries = [];
    for (const line of lines) {
      const [p, n] = line.split(/[,;\t]/);
      const cleaned = cleanPhoneNumber(p, cc);
      if (cleaned.valid) {
        entries.push({ phone: cleaned.phone, note: (n || note || '').trim() });
      }
    }
    if (entries.length === 0) {
      return res.status(400).json({ ok: false, error: 'لم يتم العثور على أرقام صالحة' });
    }
    const { added, blacklist } = store.addToBlacklist(entries);
    broadcast('blacklist', { blacklist });
    res.json({ ok: true, added, blacklist });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/blacklist/:phone', (req, res) => {
  const removed = store.removeFromBlacklist(req.params.phone);
  if (!removed) return res.status(404).json({ ok: false, error: 'الرقم غير موجود في الاستبعاد' });
  const blacklist = store.getBlacklist();
  broadcast('blacklist', { blacklist });
  res.json({ ok: true, blacklist });
});

// ---------------- Recipients & CSV APIs ----------------

app.post('/api/recipients/import', (req, res) => {
  try {
    const { rawText = '', countryCode, replace = false } = req.body || {};
    const cc = countryCode || store.getSettings().countryCode || '20';
    const existing = replace ? [] : store.getRecipients();
    const existingPhones = new Set(existing.map((r) => r.phone));
    const blacklistSet = store.getBlacklistSet();

    const parsed = parseContactsInput(rawText, cc, existingPhones, blacklistSet);
    if (replace) {
      store.setRecipients(parsed.valid);
    } else if (parsed.valid.length > 0) {
      store.appendRecipients(parsed.valid);
    }

    const recipients = store.getRecipients();
    broadcast('recipients', { recipients });
    broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });

    res.json({
      ok: true,
      report: {
        stats: parsed.stats,
        headerSkipped: parsed.headerSkipped,
        duplicates: parsed.duplicates.slice(0, 50),
        invalid: parsed.invalid.slice(0, 50),
        blacklisted: parsed.blacklisted.slice(0, 50),
      },
      recipients,
      campaign: campaign.getStatus(),
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'تعذر تحليل الأرقام' });
  }
});

app.post('/api/recipients/add-one', (req, res) => {
  try {
    const { phone = '', name = '', product = '', code = '', countryCode } = req.body || {};
    const cc = countryCode || store.getSettings().countryCode || '20';
    const cleaned = cleanPhoneNumber(phone, cc);
    if (!cleaned.valid) {
      return res.status(400).json({ ok: false, error: `الرقم غير صالح: ${cleaned.reason}` });
    }
    if (store.getBlacklistSet().has(cleaned.phone)) {
      return res.status(400).json({ ok: false, error: 'هذا الرقم موجود في قائمة الاستبعاد (Blacklist)' });
    }
    const existing = store.getRecipients();
    if (existing.some((r) => r.phone === cleaned.phone)) {
      return res.status(400).json({ ok: false, error: 'هذا الرقم موجود بالفعل في القائمة' });
    }
    const item = {
      id: `${Date.now().toString(36)}_q_${Math.random().toString(36).slice(2, 7)}`,
      phone: cleaned.phone,
      name: String(name || '').trim(),
      product: String(product || '').trim(),
      code: String(code || '').trim(),
      status: 'pending',
      sentAt: null,
      renderedMessage: '',
      error: '',
      templateName: '',
    };
    store.appendRecipients([item]);
    const recipients = store.getRecipients();
    broadcast('recipients', { recipients });
    broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
    res.json({ ok: true, recipient: item, recipients, campaign: campaign.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'تعذر إضافة الرقم' });
  }
});

app.post('/api/recipients/retry-failed', (req, res) => {
  const result = store.retryFailedRecipients();
  broadcast('recipients', { recipients: result.recipients });
  broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
  res.json({ ok: true, count: result.count, recipients: result.recipients, campaign: campaign.getStatus() });
});

app.delete('/api/recipients', (req, res) => {
  if (campaign.state === 'running') campaign.stop();
  store.clearRecipients();
  const recipients = store.getRecipients();
  broadcast('recipients', { recipients });
  broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
  res.json({ ok: true, recipients, campaign: campaign.getStatus() });
});

app.patch('/api/recipients/:id', (req, res) => {
  const { status } = req.body || {};
  const allowed = ['pending', 'skipped'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ ok: false, error: 'حالة غير مدعومة' });
  }
  const updated = store.updateRecipient(req.params.id, {
    status,
    error: status === 'pending' ? '' : 'تم التخطي يدوياً',
  });
  if (!updated) return res.status(404).json({ ok: false, error: 'العنصر غير موجود' });
  const recipients = store.getRecipients();
  broadcast('recipients', { recipients });
  broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
  res.json({ ok: true, recipient: updated, recipients, campaign: campaign.getStatus() });
});

app.delete('/api/recipients/:id', (req, res) => {
  const removed = store.removeRecipient(req.params.id);
  if (!removed) return res.status(404).json({ ok: false, error: 'العنصر غير موجود' });
  const recipients = store.getRecipients();
  broadcast('recipients', { recipients });
  broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
  res.json({ ok: true, recipients, campaign: campaign.getStatus() });
});

app.get('/api/recipients/export', (req, res) => {
  const csv = generateReportCsv(store.getRecipients());
  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `whatsapp-report-${dateTag}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

// ---------------- Campaign History APIs ----------------

app.get('/api/history', (req, res) => {
  res.json({ ok: true, history: store.getHistory() });
});

app.post('/api/history', (req, res) => {
  const { name = '' } = req.body || {};
  const entry = store.archiveCampaign({
    name,
    startedAt: campaign.startedAt,
    finishedAt: campaign.finishedAt || new Date().toISOString(),
    stats: campaign.getStats(),
  });
  if (!entry) {
    return res.status(400).json({ ok: false, error: 'القائمة فارغة، لا توجد بيانات لحفظها' });
  }
  const history = store.getHistory();
  broadcast('history', { history });
  res.json({ ok: true, history });
});

app.get('/api/history/:id/export', (req, res) => {
  const entry = store.getHistoryEntry(req.params.id);
  if (!entry || !Array.isArray(entry.recipientsSnapshot)) {
    return res.status(404).json({ ok: false, error: 'السجل غير موجود' });
  }
  const csv = generateReportCsv(entry.recipientsSnapshot);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="campaign-${entry.id}.csv"`);
  res.send(csv);
});

app.delete('/api/history/:id', (req, res) => {
  const deleted = store.deleteHistoryEntry(req.params.id);
  if (!deleted) return res.status(404).json({ ok: false, error: 'السجل غير موجود' });
  const history = store.getHistory();
  broadcast('history', { history });
  res.json({ ok: true, history });
});

// ---------------- Campaign Control APIs ----------------

app.post('/api/campaign/start', (req, res) => {
  try {
    const status = campaign.start();
    res.json({ ok: true, campaign: status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/campaign/pause', (req, res) => {
  res.json({ ok: true, campaign: campaign.pause() });
});

app.post('/api/campaign/resume', (req, res) => {
  try {
    res.json({ ok: true, campaign: campaign.resume() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/campaign/skip', (req, res) => {
  res.json({ ok: true, campaign: campaign.skip() });
});

app.post('/api/campaign/stop', (req, res) => {
  res.json({ ok: true, campaign: campaign.stop() });
});

app.post('/api/campaign/reset', (req, res) => {
  const status = campaign.resetQueue();
  res.json({ ok: true, campaign: status, recipients: store.getRecipients() });
});

// Static assets & SPA fallback (Express 5 safe)
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'المسار غير موجود' });
  }
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = app.listen(PORT, HOST, () => {
  console.log(`\n🚀 راسل واتساب يعمل الآن على: http://localhost:${PORT}`);
  console.log(`📱 افتح Chrome على الرابط بالأعلى، وللمرات الجاية اكتب في Termux: wa\n`);
  whatsapp.autoResumeIfSaved();
});

function shutdown(signal) {
  console.log(`\n[${signal}] جاري إغلاق الخادم بأمان...`);
  try {
    campaign.stop();
    store.saveImmediate();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
