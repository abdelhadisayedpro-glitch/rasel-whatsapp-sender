import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/store.js';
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
app.use(express.json({ limit: '5mb' }));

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

whatsapp.on('state', (state) => {
  broadcast('whatsapp', state);
});

campaign.on('status', (payload) => {
  broadcast('campaign', payload);
});

campaign.on('recipients', (recipients) => {
  broadcast('recipients', { recipients });
});

// Keep SSE alive behind reverse proxies (Render, Railway, Nginx)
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

  // Send immediate snapshot
  res.write(
    `event: init\ndata: ${JSON.stringify({
      whatsapp: whatsapp.getState(),
      campaign: campaign.getStatus(),
      settings: store.getSettings(),
      templates: store.getTemplates(),
      recipients: store.getRecipients(),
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
    // Start async so UI responds instantly and receives QR/code over SSE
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
    if (campaign.state === 'running') {
      campaign.stop();
    }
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
    const template = String(text || store.getSettings().currentTemplate || '').trim();
    if (!template) {
      return res.status(400).json({ ok: false, error: 'اكتب نص الرسالة أولاً' });
    }
    const message = renderMessageTemplate(template, sampleContact);
    await whatsapp.sendTextMessage(parsed.phone, message, { checkExists: false });
    res.json({ ok: true, phone: parsed.phone, message });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'فشل إرسال الرسالة التجريبية' });
  }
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
  if (!deleted) {
    return res.status(404).json({ ok: false, error: 'القالب غير موجود' });
  }
  const templates = store.getTemplates();
  broadcast('templates', { templates });
  res.json({ ok: true, templates });
});

app.post('/api/preview', (req, res) => {
  const { template = '', contact = {} } = req.body || {};
  const rendered = renderMessageTemplate(template, contact);
  res.json({ ok: true, rendered });
});

// ---------------- Recipients & CSV APIs ----------------

app.post('/api/recipients/import', (req, res) => {
  try {
    const { rawText = '', countryCode, replace = false } = req.body || {};
    const cc = countryCode || store.getSettings().countryCode || '20';
    const existing = replace ? [] : store.getRecipients();
    const existingPhones = new Set(existing.map((r) => r.phone));

    const parsed = parseContactsInput(rawText, cc, existingPhones);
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
  if (campaign.state === 'running') {
    campaign.stop();
  }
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
  if (!updated) {
    return res.status(404).json({ ok: false, error: 'العنصر غير موجود' });
  }
  const recipients = store.getRecipients();
  broadcast('recipients', { recipients });
  broadcast('campaign', { campaign: campaign.getStatus(), soundEvent: null });
  res.json({ ok: true, recipient: updated, recipients, campaign: campaign.getStatus() });
});

app.delete('/api/recipients/:id', (req, res) => {
  const removed = store.removeRecipient(req.params.id);
  if (!removed) {
    return res.status(404).json({ ok: false, error: 'العنصر غير موجود' });
  }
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
  const status = campaign.pause();
  res.json({ ok: true, campaign: status });
});

app.post('/api/campaign/resume', (req, res) => {
  try {
    const status = campaign.resume();
    res.json({ ok: true, campaign: status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/campaign/skip', (req, res) => {
  const status = campaign.skip();
  res.json({ ok: true, campaign: status });
});

app.post('/api/campaign/stop', (req, res) => {
  const status = campaign.stop();
  res.json({ ok: true, campaign: status });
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
  console.log(`📱 للوصول من الموبايل على نفس الشبكة استخدم عنوان IP الخاص بالجهاز مع المنفذ ${PORT}\n`);
  whatsapp.autoResumeIfSaved();
});

// Graceful shutdown
function shutdown(signal) {
  console.log(`\n[${signal}] جاري إغلاق الخادم بأمان...`);
  try {
    campaign.stop();
    store.saveImmediate();
  } catch {
    // ignore
  }
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
