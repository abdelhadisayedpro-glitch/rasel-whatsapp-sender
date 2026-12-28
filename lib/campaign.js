import EventEmitter from 'node:events';
import { estimateTotalSeconds, renderMessageTemplate } from './utils.js';

/**
 * محرك تشغيل الحملة على الخادم
 * يعمل بشكل مستقل حتى لو أغلقت شاشة الموبايل مؤقتاً، ويُحدّث الواجهة لحظياً عبر SSE
 */
export class CampaignEngine extends EventEmitter {
  constructor(store, whatsapp) {
    super();
    this.store = store;
    this.whatsapp = whatsapp;

    this.state = 'idle'; // idle | running | paused | completed | stopped
    this.phase = 'idle'; // idle | sending | waiting | cooldown | paused | completed | error
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.sentSinceCooldown = 0;
    this.lastEvent = '';
    this.lastError = '';
    this.startedAt = null;
    this.finishedAt = null;

    this._timer = null;
    this._activeDelayMs = 0;
    this._phaseToken = 0;
    this._skipRequested = false;
    this._pauseRequested = false;
    this._nextPhaseAfterWait = 'next'; // 'next' | 'after_cooldown'
    this._lastPendingAction = null; // لتحديد ماذا يحدث عند الاستكمال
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
      countdownSeconds: this.countdownSeconds,
      countdownTotal: this.countdownTotal,
      sentSinceCooldown: this.sentSinceCooldown,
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
      soundEvent, // null | 'tick_done' | 'cooldown_done' | 'completed' | 'error'
    });
  }

  emitRecipients() {
    this.emit('recipients', this.store.getRecipients());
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

  _nextPendingRecipient() {
    return this.store.getRecipients().find((r) => r.status === 'pending') || null;
  }

  start() {
    if (this.state === 'running') {
      return this.getStatus();
    }

    if (this.whatsapp.status !== 'connected') {
      throw new Error('يرجى ربط حساب واتساب أولاً قبل بدء الإرسال');
    }

    const template = (this.store.getSettings().currentTemplate || '').trim();
    if (!template) {
      throw new Error('يرجى كتابة نص الرسالة أولاً');
    }

    const next = this._nextPendingRecipient();
    if (!next) {
      throw new Error('لا توجد أرقام في حالة "في الانتظار" للإرسال');
    }

    this._pauseRequested = false;
    this._skipRequested = false;
    this.lastError = '';
    this.finishedAt = null;
    if (!this.startedAt || this.state === 'completed' || this.state === 'idle' || this.state === 'stopped') {
      this.startedAt = new Date().toISOString();
      this.sentSinceCooldown = 0;
    }

    this.state = 'running';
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
    this.state = 'running';
    this.lastError = '';

    // إذا كان قد توقف وسط عداد انتظار أو استراحة، نكمل العد التنازلي المتبقي
    if (this.countdownSeconds > 0 && this._lastPendingAction) {
      const action = this._lastPendingAction;
      this.phase = action === 'cooldown' ? 'cooldown' : 'waiting';
      this.lastEvent = action === 'cooldown' ? 'جاري استكمال عداد الاستراحة...' : 'جاري استكمال العداد التنازلي...';
      this.emitStatus();
      this._startCountdown(this.countdownSeconds, action, { keepTotal: true });
      return this.getStatus();
    }

    this._processNext();
    return this.getStatus();
  }

  skip() {
    if (this.state === 'running' && (this.phase === 'waiting' || this.phase === 'cooldown')) {
      const wasCooldown = this.phase === 'cooldown';
      this._clearTimer();
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this._lastPendingAction = null;

      if (wasCooldown) {
        this.lastEvent = 'تم تخطي الاستراحة، جاري متابعة الإرسال...';
        this.emitStatus();
        this._processNext();
      } else {
        // إذا كنا في انتظار الرقم القادم، نتخطى الرقم التالي فعلياً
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

    // حتى لو متوقف مؤقتاً أو في البداية، تخطي الرقم القادم أو الحالي في الانتظار
    if (this.state === 'paused' && this.phase === 'paused' && this._lastPendingAction === 'cooldown') {
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this._lastPendingAction = null;
      this.lastEvent = 'تم تخطي الاستراحة المتبقية.';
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
    this.currentRecipientId = null;
    this.currentRecipientName = '';
    this.currentRecipientPhone = '';
    this.startedAt = null;
    this.finishedAt = null;
    this.lastError = '';
    this.lastEvent = 'تمت إعادة ضبط قائمة الانتظار.';
    this.store.resetRecipientsStatus();
    this.emitRecipients();
    this.emitStatus();
    return this.getStatus();
  }

  _startCountdown(seconds, kind /* 'wait' | 'cooldown' */, { keepTotal = false } = {}) {
    this._clearTimer();
    this._lastPendingAction = kind;
    this.countdownSeconds = Math.max(1, Math.round(seconds));
    if (!keepTotal || this.countdownTotal < this.countdownSeconds) {
      this.countdownTotal = this.countdownSeconds;
    }
    this.phase = kind === 'cooldown' ? 'cooldown' : 'waiting';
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
        const chime = kind === 'cooldown' ? 'cooldown_done' : 'tick_done';
        this.emitStatus(chime);
        this._processNext();
      } else {
        this.emitStatus();
      }
    }, 1000);
  }

  async _processNext() {
    if (this.state !== 'running' || this._pauseRequested) return;

    const next = this._nextPendingRecipient();
    if (!next) {
      this._clearTimer();
      this.state = 'completed';
      this.phase = 'completed';
      this.currentRecipientId = null;
      this.currentRecipientName = '';
      this.currentRecipientPhone = '';
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this.finishedAt = new Date().toISOString();
      this.lastEvent = 'اكتمل إرسال جميع الأرقام في القائمة 🎉';
      this.emitStatus('completed');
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

    const settings = this.store.getSettings();
    const messageText = renderMessageTemplate(settings.currentTemplate || '', next);

    this.currentRecipientId = next.id;
    this.currentRecipientName = next.name || '';
    this.currentRecipientPhone = next.phone;
    this.phase = 'sending';
    this.countdownSeconds = 0;
    this.countdownTotal = 0;
    this.lastEvent = `جاري الإرسال إلى ${next.name || next.phone}...`;
    this.emitStatus();

    let sendSucceeded = false;
    try {
      await this.whatsapp.sendTextMessage(next.phone, messageText, {
        checkExists: Boolean(settings.checkOnWhatsApp),
      });
      this.store.updateRecipient(next.id, {
        status: 'sent',
        sentAt: new Date().toISOString(),
        renderedMessage: messageText,
        error: '',
      });
      sendSucceeded = true;
      this.sentSinceCooldown += 1;
      this.lastEvent = `تم الإرسال بنجاح إلى ${next.name || next.phone}`;
    } catch (err) {
      const errMsg = err?.message || 'فشل الإرسال';
      this.store.updateRecipient(next.id, {
        status: 'failed',
        sentAt: new Date().toISOString(),
        renderedMessage: messageText,
        error: errMsg,
      });
      this.lastError = `فشل الإرسال إلى ${next.phone}: ${errMsg}`;
      this.lastEvent = this.lastError;
    }

    this.emitRecipients();

    if (this.state !== 'running' || this._pauseRequested) {
      return;
    }

    const upcoming = this._nextPendingRecipient();
    if (!upcoming) {
      this._clearTimer();
      this.state = 'completed';
      this.phase = 'completed';
      this.currentRecipientId = null;
      this.currentRecipientName = '';
      this.currentRecipientPhone = '';
      this.countdownSeconds = 0;
      this.countdownTotal = 0;
      this.finishedAt = new Date().toISOString();
      this.lastEvent = 'اكتمل إرسال القائمة بالكامل 🎉';
      this.emitStatus('completed');
      return;
    }

    // تحديث المستلم القادم في البطاقة أثناء العد التنازلي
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
