'use strict';
// dispatcher.js 负责「该不该发、发到哪、发多少」：静默期去重、邮件聚合、桌面通知。
// rules.js 只回答「现在发生什么」，这里回答「要不要打扰你」。
const { EventEmitter } = require('events');

const MAX_TIMELINE = 200;

class Dispatcher extends EventEmitter {
  constructor({ settings, mailer, notify }) {
    super();
    this.settings = settings;
    this.mailer = mailer;
    this.notify = notify; // (event) => void，由主进程注入 Electron Notification
    this.lastSent = new Map(); // `${type}:${uid}` -> ts
    this.timelineLast = new Map(); // 时间线专用的 60s 去重表
    this.timeline = []; // 最近事件，供 UI 时间线
    this.counters = { total: 0, critical: 0, mailed: 0, suppressed: 0, day: new Date().toDateString() };
    this.queue = Promise.resolve();
  }

  keyOf(e) {
    return `${e.type}:${e.uid || 'pool'}`;
  }

  silenceFor(e, cfg) {
    const mins = e.severity === 'critical' ? cfg.criticalSilenceMinutes : cfg.silenceMinutes;
    return Math.max(1, Number(mins) || 30) * 60_000;
  }

  // 账号恢复 / 全池恢复时，清掉该范围内所有旧静默键，
  // 否则「恢复 → 再次异常」会被上一轮的静默期吃掉。
  clearSilence(prefix) {
    for (const k of [...this.lastSent.keys()]) {
      if (k.endsWith(prefix)) this.lastSent.delete(k);
    }
  }

  dispatch(events) {
    if (!Array.isArray(events) || events.length === 0) return [];
    const today = new Date().toDateString();
    if (today !== this.counters.day) {
      this.counters = { total: 0, critical: 0, mailed: 0, suppressed: 0, day: today };
    }

    const cfg = this.settings.get('alerts');
    const now = Date.now();
    const stamped = events.map((e) => ({ ...e, at: now }));

    // 计数按「本轮实际发生」统计（含被静默的），时间线只记「真正发出去的」，
    // 否则持续状态（例如积分一直在阈值以下）会每 15 秒刷一条，把面板冲掉。
    for (const e of stamped) {
      this.counters.total += 1;
      if (e.severity === 'critical') this.counters.critical += 1;
      if (e.type === 'account_recovered' || e.type === 'account_credit_recovered') this.clearSilence(`:${e.uid}`);
      if (e.type === 'pool_recovered') this.clearSilence(':pool');
    }

    if (!cfg.enabled) {
      this.pushTimeline(stamped);
      return stamped;
    }

    const fresh = [];
    for (const e of stamped) {
      const key = this.keyOf(e);
      const last = this.lastSent.get(key) || 0;
      if (now - last < this.silenceFor(e, cfg)) {
        this.counters.suppressed += 1;
        continue;
      }
      this.lastSent.set(key, now);
      fresh.push(e);
    }
    if (fresh.length === 0) return [];

    this.pushTimeline(fresh);

    // silent 事件只进时间线，不弹窗不邮件（如首次启动的「账号池为空」）
    const deliverable = fresh.filter((e) => !e.silent);
    if (deliverable.length === 0) return fresh;

    this.emit('events', deliverable);

    // 桌面通知：每轮最多弹 3 条，其余合并成一条，避免一屏弹窗
    if (this.settings.get('channels').desktop) {
      const top = deliverable.slice(0, 3);
      for (const e of top) this.notify(e);
      if (deliverable.length > 3) {
        this.notify({
          type: 'digest',
          severity: 'info',
          title: `另有 ${deliverable.length - 3} 条告警`,
          detail: '打开 WorkBuddy Desktop 查看完整时间线。',
        });
      }
    }

    // 邮件：同一轮聚合成一封，串行发送避免 SMTP 并发被限
    if (this.settings.get('channels').mail && this.mailer.ready()) {
      const summary = this.summaryLine(deliverable);
      this.queue = this.queue
        .then(() => this.mailer.sendEvents(deliverable, summary))
        .then(() => {
          this.counters.mailed += 1;
          this.emit('mail-sent', { count: deliverable.length, at: Date.now() });
        })
        .catch((err) => {
          this.emit('mail-error', { error: err.message, at: Date.now() });
        });
    }
    return fresh;
  }

  // 时间线自身再做一层 60 秒去重，兜住规则引擎可能反复产出的持续状态
  pushTimeline(events) {
    const now = Date.now();
    let changed = false;
    for (const e of events) {
      const key = this.keyOf(e);
      const last = this.timelineLast.get(key) || 0;
      if (now - last < 60_000) continue;
      this.timelineLast.set(key, now);
      this.timeline.unshift(e);
      changed = true;
    }
    if (this.timeline.length > MAX_TIMELINE) this.timeline.length = MAX_TIMELINE;
    if (changed) this.emit('timeline', this.timeline);
  }

  summaryLine(events) {
    const accounts = new Set(events.filter((e) => e.uid).map((e) => e.uid));
    const parts = [];
    if (accounts.size) parts.push(`涉及 ${accounts.size} 个账号`);
    const down = events.find((e) => e.type === 'pool_down');
    if (down) parts.push('全池当前不可用，需要立即处理');
    return parts.join(' · ');
  }

  async dispatchDailyReport(payload) {
    if (!this.settings.get('dailyReport').enabled) return { skipped: 'disabled' };
    if (!this.mailer.ready()) return { skipped: 'smtp-not-ready' };
    await this.mailer.sendDailyReport(payload);
    return { ok: true };
  }

  stats() {
    return {
      ...this.counters,
      since: new Date().toISOString(),
      lastMailAt: null,
    };
  }
}

module.exports = { Dispatcher };
