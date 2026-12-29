import EventEmitter from 'node:events';
import {
  estimateTotalSeconds,
  getSecondsUntilAllowedWindow,
  renderMessageTemplate,
} from './utils.js';

/**
 * محرك تشغيل الحملة على الخادم (v3)
 * يدعم: الزمن الثابت/العشوائي، استراحة المجموعات، محاكاة الكتابة، المرفقات،
 * تدوير القوالب، قائمة الاستبعاد، الإيقاف التلقائي عند الفشل المتتالي،
 * ساعات الإرسال المسموحة، الجدولة، والأرشفة التلقائية في سجل الحملات.
 */
export class CampaignEngine extends EventEmitter {
  constructor(store, whatsapp) {
    super();
    this.store = store;
    this.whatsapp = whatsapp;

    this.state = 'idle'; // idle | running | paused | completed | stopped
    this.phase = 'idle'; // idle | scheduled | window_wait | typing | sending | waiting | cooldown | paused | completed | error
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.currentTemplateName = '';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.sentSinceCooldown = 0;
    this.consecutiveFailures = 0;
    this.rotationIndex = 0;
    this.lastEvent = '';
    this.lastError = '';
    this.startedAt = null;
    this.finishedAt = null;

    this._timer = null;
    this._phaseToken = 0;
    this._pauseRequested = false;
    this._lastPendingAction = null; // 'wait' | 'cooldown' | 'scheduled' | 'window_wait'
  }

  getStats() {
    const list = this.store.getRecipients();
    const total = list.length;
    let sent = 0;
    let pending = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of list) {
      if (r.status === 'sent') sent++;
      else if (r.status === 'skipped') skipped++;
      else if (r.status === 'failed') failed++;
      else pending++;
    }
    const processed = sent + skipped + failed;
    const progressPct = total > 0 ? Math.round((processed / total) * 100) : 0;
    const etaSeconds = estimateTotalSeconds(pending, this.store.getSettings());
    return { total, sent, pending, skipped, failed, processed, progressPct, etaSeconds };
  }

  getStatus() {
    const stats = this.getStats();
    return {
      state: this.state,
      phase: this.phase,
      currentRecipientId: this.currentRecipientId,
      currentRecipientName: this.currentRecipientName,
      currentRecipientPhone: this.currentRecipientPhone,
      currentTemplateName: this.currentTemplateName,
      countdownSeconds: this.countdownSeconds,
      countdownTotal: this.countdownTotal,
      sentSinceCooldown: this.sentSinceCooldown,
      consecutiveFailures: this.consecutiveFailures,
      lastEvent: this.lastEvent,
      lastError: this.lastError,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      stats,
    };
  }

  emitStatus(soundEvent = null) {
    this.emit('status', {
      campaign: this.getStatus(),
      soundEvent,
    });
  }

  emitRecipients() {
    this.emit('recipients', this.store.getRecipients());
  }

  emitHistory() {
    this.emit('history', this.store.getHistory());
  }

  _clearTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _pickDelaySeconds() {
    const s = this.store.getSettings();
    if (s.delayMode === 'fixed') {
      return Math.max(1, Number(s.fixedDelay) || 10);
    }
    const min = Math.max(1, Number(s.minDelay) || 10);
    const max = Math.max(min, Number(s.maxDelay) || 25);
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  _pickTypingSeconds() {
    const s = this.store.getSettings();
    if (!s.typingEnabled) return 0;
    const min = Math.max(1, Number(s.typingMin) || 2);
    const max = Math.max(min, Number(s.typingMax) || 5);
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  _pickTemplate() {
    const s = this.store.getSettings();
    if (s.rotationEnabled && Array.isArray(s.rotationTemplateIds) && s.rotationTemplateIds.length > 0) {
      const pool = s.rotationTemplateIds
        .map((id) => this.store.getTemplates().find((t) => t.id === id))
        .filter(Boolean);
      if (pool.length > 0) {
        const chosen = pool[this.rotationIndex % pool.length];
        this.rotationIndex += 1;
        return { content: chosen.content, name: chosen.name };
      }
    }
    return { content: s.currentTemplate || '', name: 'القالب الحالي' };
  }

  _nextPendingRecipient() {
    return this.store.getRecipients().find((r) => r.status === 'pending') || null;
  }

  _completeCampaign() {
    this._clearTimer();
    this.state = 'completed';
    this.phase = 'completed';
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.currentTemplateName = '';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.finishedAt = new Date().toISOString();
    this.lastEvent = 'اكتمل إرسال القائمة بالكامل 🎉';
    // حفظ نسخة تلقائية في سجل الحملات
    try {
      this.store.archiveCampaign({
        startedAt: this.startedAt,
        finishedAt: this.finishedAt,
        stats: this.getStats(),
      });
      this.emitHistory();
    } catch {
      // ignore archive error
    }
    this.emitStatus('completed');
  }

  start() {
    if (this.state === 'running') {
      return this.getStatus();
    }

    if (this.whatsapp.status !== 'connected') {
      throw new Error('يرجى ربط حساب واتساب أولاً قبل بدء الإرسال');
    }

    const s = this.store.getSettings();
    const hasRotation = s.rotationEnabled && Array.isArray(s.rotationTemplateIds) && s.rotationTemplateIds.length > 0;
    const template = (s.currentTemplate || '').trim();
    const hasAttachment = Boolean(this.store.getAttachment());
    if (!hasRotation && !template && !hasAttachment) {
      throw new Error('يرجى كتابة نص الرسالة أو اختيار مرفق أو تفعيل تدوير القوالب');
    }

    const next = this._nextPendingRecipient();
    if (!next) {
      throw new Error('لا توجد أرقام في حالة "في الانتظار" للإرسال');
    }

    this._pauseRequested = false;
    this.lastError = '';
    this.finishedAt = null;
    if (!this.startedAt || this.state === 'completed' || this.state === 'idle' || this.state === 'stopped') {
      this.startedAt = new Date().toISOString();
      this.sentSinceCooldown = 0;
      this.consecutiveFailures = 0;
      this.rotationIndex = 0;
    }

    this.state = 'running';

    // جدولة وقت الإرسال إذا كان في المستقبل
    if (s.scheduledStartAt) {
      const targetTs = Date.parse(s.scheduledStartAt);
      const diffSec = Math.ceil((targetTs - Date.now()) / 1000);
      if (Number.isFinite(diffSec) && diffSec > 2) {
        const dtLabel = new Date(targetTs).toLocaleString('ar-EG', {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
        this.lastEvent = `مجدول للبدء تلقائياً في ${dtLabel}...`;
        this._startCountdown(diffSec, 'scheduled');
        return this.getStatus();
      }
      // إذا حان الوقت نمسح الموعد القديم
      this.store.updateSettings({ scheduledStartAt: null });
    }

    this.lastEvent = 'بدأ الإرسال التلقائي...';
    this.emitStatus();
    this._processNext();
    return this.getStatus();
  }

  pause() {
    if (this.state !== 'running') return this.getStatus();
    this._pauseRequested = true;
    this._clearTimer();
    this.state = 'paused';
    this.phase = 'paused';
    this.lastEvent = 'تم الإيقاف المؤقت. اضغط "استكمال" للمتابعة.';
    this.emitStatus();
    return this.getStatus();
  }

  resume() {
    if (this.state !== 'paused') return this.getStatus();
    if (this.whatsapp.status !== 'connected') {
      throw new Error('واتساب غير متصل حالياً. يرجى إعادة الربط ثم الاستكمال.');
    }
    this._pauseRequested = false;
    this.consecutiveFailures = 0;
    this.state = 'running';
    this.lastError = '';

    if (this.countdownSeconds > 0 && this._lastPendingAction) {
      const action = this._lastPendingAction;
      this.phase =
        action === 'cooldown'
          ? 'cooldown'
          : action === 'scheduled'
          ? 'scheduled'
          : action === 'window_wait'
          ? 'window_wait'
          : 'waiting';
      this.lastEvent = 'جاري استكمال العداد...';
      this.emitStatus();
      this._startCountdown(this.countdownSeconds, action, { keepTotal: true });
      return this.getStatus();
    }

    this._processNext();
    return this.getStatus();
  }

  skip() {
    if (
      this.state === 'running' &&
      (this.phase === 'waiting' || this.phase === 'cooldown' || this.phase === 'scheduled' || this.phase === 'window_wait')
    ) {
      const prevPhase = this.phase;
      this._clearTimer();
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this._lastPendingAction = null;

      if (prevPhase === 'cooldown') {
        this.lastEvent = 'تم تخطي الاستراحة، جاري متابعة الإرسال...';
        this.emitStatus();
        this._processNext();
      } else if (prevPhase === 'scheduled') {
        this.store.updateSettings({ scheduledStartAt: null });
        this.lastEvent = 'تم تخطي الانتظار المجدول، بدأ الإرسال الآن!';
        this.emitStatus();
        this._processNext();
      } else if (prevPhase === 'window_wait') {
        this.lastEvent = 'تم تجاوز انتظار ساعات العمل لهذا الإرسال...';
        this.emitStatus();
        this._processNext({ bypassWindow: true });
      } else {
        const next = this._nextPendingRecipient();
        if (next) {
          this.store.updateRecipient(next.id, { status: 'skipped', error: 'تم التخطي يدوياً' });
          this.lastEvent = `تم تخطي ${next.name || next.phone}`;
          this.emitRecipients();
        }
        this.emitStatus();
        this._processNext();
      }
      return this.getStatus();
    }

    if (this.state === 'paused' && (this._lastPendingAction === 'cooldown' || this._lastPendingAction === 'scheduled')) {
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this._lastPendingAction = null;
      this.lastEvent = 'تم تخطي الانتظار المتبقي.';
      this.emitStatus();
      return this.getStatus();
    }

    const next = this._nextPendingRecipient();
    if (next) {
      this.store.updateRecipient(next.id, { status: 'skipped', error: 'تم التخطي يدوياً' });
      this.lastEvent = `تم تخطي ${next.name || next.phone}`;
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this.emitRecipients();
      this.emitStatus();
    }
    return this.getStatus();
  }

  stop() {
    this._clearTimer();
    this._phaseToken++;
    this._pauseRequested = false;
    this._lastPendingAction = null;
    this.state = 'stopped';
    this.phase = 'idle';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.currentTemplateName = '';
    this.lastEvent = 'تم إيقاف التشغيل.';
    this.emitStatus();
    return this.getStatus();
  }

  resetQueue() {
    this._clearTimer();
    this._phaseToken++;
    this._pauseRequested = false;
    this._lastPendingAction = null;
    this.state = 'idle';
    this.phase = 'idle';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.sentSinceCooldown = 0;
    this.consecutiveFailures = 0;
    this.rotationIndex = 0;
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.currentTemplateName = '';
    this.startedAt = null;
    this.finishedAt = null;
    this.lastError = '';
    this.lastEvent = 'تمت إعادة ضبط قائمة الانتظار.';
    this.store.resetRecipientsStatus();
    this.emitRecipients();
    this.emitStatus();
    return this.getStatus();
  }

  _startCountdown(seconds, kind /* 'wait' | 'cooldown' | 'scheduled' | 'window_wait' */, { keepTotal = false } = {}) {
    this._clearTimer();
    this._lastPendingAction = kind;
    this.countdownSeconds = Math.max(1, Math.round(seconds));
    if (!keepTotal || this.countdownTotal < this.countdownSeconds) {
      this.countdownTotal = this.countdownSeconds;
    }
    this.phase =
      kind === 'cooldown'
        ? 'cooldown'
        : kind === 'scheduled'
        ? 'scheduled'
        : kind === 'window_wait'
        ? 'window_wait'
        : 'waiting';
    this.emitStatus();

    const token = ++this._phaseToken;
    this._timer = setInterval(() => {
      if (token !== this._phaseToken || this.state !== 'running') {
        this._clearTimer();
        return;
      }

      this.countdownSeconds = Math.max(0, this.countdownSeconds - 1);
      if (this.countdownSeconds <= 0) {
        this._clearTimer();
        this._lastPendingAction = null;
        this.countdownTotal = 0;
        if (kind === 'scheduled') {
          this.store.updateSettings({ scheduledStartAt: null });
        }
        const chime = kind === 'cooldown' || kind === 'scheduled' || kind === 'window_wait' ? 'cooldown_done' : 'tick_done';
        this.emitStatus(chime);
        this._processNext();
      } else {
        this.emitStatus();
      }
    }, 1000);
  }

  async _processNext({ bypassWindow = false } = {}) {
    if (this.state !== 'running' || this._pauseRequested) return;

    const next = this._nextPendingRecipient();
    if (!next) {
      this._completeCampaign();
      return;
    }

    const settings = this.store.getSettings();

    // التحقق من نافذة الساعات المسموحة
    if (!bypassWindow && settings.allowedHoursEnabled) {
      const waitWindowSec = getSecondsUntilAllowedWindow(
        new Date(),
        settings.allowedStartHour,
        settings.allowedEndHour
      );
      if (waitWindowSec > 0) {
        this.lastEvent = `خارج ساعات الإرسال المسموحة (${settings.allowedStartHour}:00–${settings.allowedEndHour}:00) — سيتم الاستكمال تلقائياً.`;
        this._startCountdown(waitWindowSec, 'window_wait');
        return;
      }
    }

    // التحقق من قائمة الاستبعاد (Blacklist)
    if (this.store.getBlacklistSet().has(next.phone)) {
      this.store.updateRecipient(next.id, {
        status: 'skipped',
        error: 'في قائمة الاستبعاد (Blacklist)',
      });
      this.lastEvent = `تم تخطي ${next.name || next.phone} (في قائمة الاستبعاد)`;
      this.emitRecipients();
      this.emitStatus();
      this._processNext();
      return;
    }

    if (this.whatsapp.status !== 'connected') {
      this._clearTimer();
      this.state = 'paused';
      this.phase = 'error';
      this.lastError = 'انقطع اتصال واتساب. تم إيقاف الإرسال مؤقتاً لحماية القائمة.';
      this.lastEvent = 'انقطع اتصال واتساب — أعد الربط ثم اضغط استكمال.';
      this.emitStatus('error');
      return;
    }

    const chosenTemplate = this._pickTemplate();
    const messageText = renderMessageTemplate(chosenTemplate.content, next);
    const attachment = this.store.getAttachment();
    const typingSec = this._pickTypingSeconds();

    this.currentRecipientId = next.id;
    this.currentRecipientName = next.name || '';
    this.currentRecipientPhone = next.phone;
    this.currentTemplateName = chosenTemplate.name;
    this.phase = typingSec > 0 ? 'typing' : 'sending';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.lastEvent =
      typingSec > 0
        ? `جاري محاكاة الكتابة (${typingSec}ث) لـ ${next.name || next.phone}...`
        : `جاري الإرسال إلى ${next.name || next.phone}...`;
    this.emitStatus();

    let sendSucceeded = false;
    try {
      await this.whatsapp.sendTextMessage(next.phone, messageText, {
        checkExists: Boolean(settings.checkOnWhatsApp),
        typingSeconds: typingSec,
        attachment,
      });
      this.store.updateRecipient(next.id, {
        status: 'sent',
        sentAt: new Date().toISOString(),
        renderedMessage: messageText,
        templateName: chosenTemplate.name,
        error: '',
      });
      sendSucceeded = true;
      this.sentSinceCooldown += 1;
      this.consecutiveFailures = 0;
      this.lastEvent = `تم الإرسال بنجاح إلى ${next.name || next.phone}`;
    } catch (err) {
      const errMsg = err?.message || 'فشل الإرسال';
      this.store.updateRecipient(next.id, {
        status: 'failed',
        sentAt: new Date().toISOString(),
        renderedMessage: messageText,
        templateName: chosenTemplate.name,
        error: errMsg,
      });
      this.consecutiveFailures += 1;
      this.lastError = `فشل الإرسال إلى ${next.phone}: ${errMsg}`;
      this.lastEvent = this.lastError;
    }

    this.emitRecipients();

    if (this.state !== 'running' || this._pauseRequested) {
      return;
    }

    // إيقاف تلقائي ذكي عند الفشل المتتالي
    const threshold = Math.max(1, Number(settings.autoPauseThreshold) || 4);
    if (!sendSucceeded && settings.autoPauseEnabled && this.consecutiveFailures >= threshold) {
      this._clearTimer();
      this.state = 'paused';
      this.phase = 'error';
      this.lastError = `تم الإيقاف التلقائي بعد ${this.consecutiveFailures} أخطاء متتالية لحماية رقمك. تحقق من الاتصال أو من الرقم ثم اضغط استكمال.`;
      this.lastEvent = this.lastError;
      this.emitStatus('error');
      return;
    }

    const upcoming = this._nextPendingRecipient();
    if (!upcoming) {
      this._completeCampaign();
      return;
    }

    this.currentRecipientId = upcoming.id;
    this.currentRecipientName = upcoming.name || '';
    this.currentRecipientPhone = upcoming.phone;

    // فحص استراحة المجموعات (Batch Cooldown)
    if (
      sendSucceeded &&
      settings.cooldownEnabled &&
      this.sentSinceCooldown >= Math.max(1, Number(settings.cooldownEvery) || 10)
    ) {
      this.sentSinceCooldown = 0;
      const cooldownSec = Math.max(5, Number(settings.cooldownDuration) || 120);
      this.lastEvent = `استراحة تلقائية لحماية الرقم لمدة ${cooldownSec} ثانية قبل متابعة الإرسال...`;
      this._startCountdown(cooldownSec, 'cooldown');
      return;
    }

    const waitSec = this._pickDelaySeconds();
    this.lastEvent = `انتظار ${waitSec} ثانية قبل الإرسال إلى ${upcoming.name || upcoming.phone}`;
    this._startCountdown(waitSec, 'wait');
  }
}
