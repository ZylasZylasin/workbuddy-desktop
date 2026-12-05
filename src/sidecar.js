'use strict';
// sidecar.js 管理上游网关 wb2api.exe 的生命周期。
//
// 设计原则：**不碰上游源码**。壳只负责「启动它、等它就绪、崩了拉起来、退出时收尸」，
// 上游发新版时替换 resources/wb2api.exe 即可，壳不需要改一行代码。
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { runtimeDir, sidecarPath } = require('./paths');

const READY_TIMEOUT_MS = 45_000;
const MAX_RESTARTS = 5;
const RESTART_WINDOW_MS = 10 * 60_000;

class Sidecar extends EventEmitter {
  constructor({ port = 7863 } = {}) {
    super();
    this.port = port;
    this.proc = null;
    this.state = 'stopped'; // stopped | starting | ready | crashed | missing
    this.restarts = [];
    this.stopping = false;
    this.logPath = path.join(runtimeDir(), 'logs', 'sidecar.log');
  }

  get running() {
    return this.state === 'ready' || this.state === 'starting';
  }

  // 上游把 api_key 在启动日志里打印一次；也允许用户直接改 config.json。
  readApiKey() {
    const cfgPath = path.join(runtimeDir(), 'config.json');
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const cfg = JSON.parse(raw);
      return typeof cfg.api_key === 'string' ? cfg.api_key : '';
    } catch {
      return '';
    }
  }

  async start() {
    if (this.running) return;
    this.stopping = false; // 重启场景：上一次 stop 留下的标志必须复位，否则新进程退出会被当成"正常关闭"
    const exe = sidecarPath();
    if (!exe) {
      this.state = 'missing';
      this.emit('state', { state: this.state });
      this.emit('log', { level: 'error', line: `未找到 wb2api.exe（应放在 ${path.join(process.resourcesPath || '', 'wb2api.exe')}）` });
      return;
    }

    this.state = 'starting';
    this.emit('state', { state: this.state, exe });

    this.proc = spawn(exe, [], {
      cwd: runtimeDir(),
      windowsHide: true,
      env: { ...process.env },
    });

    const append = (chunk, level) => {
      const text = chunk.toString('utf8');
      try {
        fs.appendFileSync(this.logPath, text);
      } catch { /* 日志写不进去不影响主流程 */ }
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) this.emit('log', { level, line: line.trim() });
      }
    };
    this.proc.stdout.on('data', (c) => append(c, 'info'));
    this.proc.stderr.on('data', (c) => append(c, 'warn'));

    // spawn 失败（exe 被删、被杀软隔离、无执行权限）会走 error 而不是 exit。
    // 不接这个事件，Node 会把它当未捕获异常直接崩掉主进程。
    let spawnFailed = false;
    this.proc.on('error', (err) => {
      spawnFailed = true;
      this.proc = null;
      this.state = 'crashed';
      const msg = `启动网关失败：${err.message}（${exe}）`;
      try { fs.appendFileSync(this.logPath, msg + '\n'); } catch { /* ignore */ }
      this.emit('log', { level: 'error', line: msg });
      this.emit('state', { state: this.state, error: err.message });
    });

    this.proc.on('exit', (code, signal) => {
      if (spawnFailed) return; // error 分支已处理，避免重复排程
      this.proc = null;
      if (this.stopping) {
        this.state = 'stopped';
        this.emit('state', { state: this.state });
        return;
      }
      this.state = 'crashed';
      this.emit('state', { state: this.state, code, signal });
      this.scheduleRestart(code, signal);
    });

    const ok = await this.waitReady(() => spawnFailed || !this.proc);
    if (ok) {
      this.state = 'ready';
      this.emit('state', { state: this.state, port: this.port });
    } else {
      this.emit('log', { level: 'error', line: `等待网关就绪超时（${READY_TIMEOUT_MS / 1000}s），请检查 ${this.logPath}` });
    }
  }

  // 就绪判定：/healthz 能给出任意 HTTP 响应即视为进程活着。
  // 注意「没有账号」时上游返回 503，那也是就绪——只是池是空的。
  waitReady(isDead) {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    return new Promise((resolve) => {
      const tick = () => {
        if (isDead && isDead()) return resolve(false);
        if (Date.now() > deadline) return resolve(false);
        this.probe().then((alive) => {
          if (alive) return resolve(true);
          setTimeout(tick, 500);
        });
      };
      tick();
    });
  }

  probe() {
    return new Promise((resolve) => {
      const req = http.get(
        { host: '127.0.0.1', port: this.port, path: '/healthz', timeout: 1500 },
        (res) => {
          res.resume();
          resolve(true); // 200 或 503 都算活着
        },
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    });
  }

  scheduleRestart(code, signal) {
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) {
      this.emit('log', { level: 'error', line: `10 分钟内已重启 ${MAX_RESTARTS} 次，停止自动重启（code=${code} signal=${signal}）` });
      return;
    }
    const delay = Math.min(1000 * 2 ** this.restarts.length, 16_000);
    this.restarts.push(now);
    this.emit('log', { level: 'warn', line: `${delay}ms 后重启网关（第 ${this.restarts.length} 次）` });
    this._restartTimer = setTimeout(() => this.start(), delay);
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this._restartTimer);
    if (!this.proc) {
      this.state = 'stopped';
      this.emit('state', { state: this.state });
      return;
    }
    const p = this.proc;
    this.proc = null;
    try {
      p.kill();
    } catch { /* 已退出 */ }
    await new Promise((r) => setTimeout(r, 800));
    if (p.exitCode === null) {
      try { p.kill('SIGKILL'); } catch { /* ignore */ }
    }
    this.state = 'stopped';
    this.emit('state', { state: this.state });
  }
}

module.exports = { Sidecar };
