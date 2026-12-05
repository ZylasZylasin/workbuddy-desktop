'use strict';
// watcher.js 定时拉 /status，维护上一轮快照与余额历史，把事件交给 dispatcher。
// 它只做采样与调度，判定逻辑全在 rules.js。
const { EventEmitter } = require('events');
const { evaluate } = require('./rules');

const HISTORY_MAX_AGE_MS = 48 * 3600_000;

class Watcher extends EventEmitter {
  constructor({ client, settings, dispatcher, intervalMs = 15_000 }) {
    super();
    this.client = client;
    this.settings = settings;
    this.dispatcher = dispatcher;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.prev = null;
    this.lastStatus = null;
    this.lastError = null;
    this.history = new Map(); // uid -> [{t, credits}]
    this.failStreak = 0;
  }

  start() {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  setInterval_(ms) {
    this.intervalMs = Math.max(5000, ms);
    if (this.timer) {
      this.stop();
      this.start();
    }
  }

  async tick() {
    let status;
    try {
      status = await this.client.status();
      this.failStreak = 0;
      this.lastError = null;
    } catch (err) {
      this.failStreak += 1;
      this.lastError = err.message;
      // 网关本身挂了（不是账号问题），单独报一次，连续失败 3 次才报，避免抖动
      if (this.failStreak === 3) {
        this.dispatcher.dispatch([
          {
            type: 'sidecar_unreachable',
            severity: 'critical',
            scope: 'pool',
            title: '本地网关无响应',
            detail: `连续 3 次拉取 /status 失败：${err.message}。请检查进程是否存活、端口 ${this.client.port} 是否被占用。`,
          },
        ]);
      }
      this.emit('status', { ok: false, error: err.message, failStreak: this.failStreak });
      return;
    }

    this.recordHistory(status);
    this.lastStatus = status;

    const events = evaluate({
      prev: this.prev,
      cur: status,
      cfg: this.settings.get('alerts'),
      history: Object.fromEntries(this.history),
      now: Date.now(),
    });

    this.prev = status;
    if (events.length) this.dispatcher.dispatch(events);
    this.emit('status', { ok: true, status, events });
  }

  recordHistory(status) {
    const now = Date.now();
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    for (const a of accounts) {
      if (!a || !a.uid) continue;
      const arr = this.history.get(a.uid) || [];
      const last = arr[arr.length - 1];
      // 30 秒内的重复采样不落，避免历史膨胀
      if (!last || now - last.t >= 30_000) {
        arr.push({ t: now, credits: Number(a.credits) || 0 });
      }
      while (arr.length && now - arr[0].t > HISTORY_MAX_AGE_MS) arr.shift();
      this.history.set(a.uid, arr);
    }
    // 清掉已删除账号的历史
    const alive = new Set(accounts.map((a) => a.uid));
    for (const uid of [...this.history.keys()]) {
      if (!alive.has(uid)) this.history.delete(uid);
    }
  }
}

module.exports = { Watcher };
