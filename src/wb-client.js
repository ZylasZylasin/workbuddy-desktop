'use strict';
// wb-client.js 是上游 /panel/api/* 的极薄客户端。
// 只做三件事：拼 URL、带 Bearer、解 JSON。业务语义全部留在上游。
const http = require('http');

class WbClient {
  constructor({ port = 7863, apiKey = '' } = {}) {
    this.port = port;
    this.apiKey = apiKey;
  }

  setApiKey(key) {
    this.apiKey = key || '';
  }

  request(path, { method = 'GET', body = null, timeout = 10_000 } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
      const headers = { Accept: 'application/json' };
      if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = http.request(
        { host: '127.0.0.1', port: this.port, path, method, headers, timeout },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
            if (res.statusCode >= 400) {
              const err = new Error(`HTTP ${res.statusCode} ${path}: ${text.slice(0, 300)}`);
              err.status = res.statusCode;
              err.body = data;
              return reject(err);
            }
            resolve(data);
          });
        },
      );
      req.on('timeout', () => { req.destroy(new Error(`timeout ${path}`)); });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  health() {
    return this.request('/healthz', { timeout: 3000 });
  }

  // 账号状态汇总：{ healthy, total, accounts: [...] }
  status() {
    return this.request('/status', { timeout: 10_000 });
  }

  overview() {
    return this.request('/panel/api/overview', { timeout: 15_000 });
  }

  config() {
    return this.request('/panel/api/config', { timeout: 8000 });
  }

  // 发起设备授权，返回 { ok, url, state, realm }；url 就是官方授权页。
  loginStart(realm = 'cn') {
    return this.request('/panel/api/login/start', { method: 'POST', body: { realm }, timeout: 20_000 });
  }

  // 轮询登录态：未完成 { done:false }，完成 { done:true, ... } 且凭证已由上游落盘。
  loginPoll(state) {
    return this.request(`/panel/api/login/poll?state=${encodeURIComponent(state)}`, { timeout: 20_000 });
  }

  checkinAll() {
    return this.request('/panel/api/checkin_all', { method: 'POST', body: {}, timeout: 60_000 });
  }

  balanceAll() {
    return this.request('/panel/api/balance_all', { method: 'POST', body: {}, timeout: 120_000 });
  }

  accountAction(uid, action) {
    const safe = encodeURIComponent(uid);
    return this.request(`/panel/api/accounts/${safe}/${action}`, { method: 'POST', body: {}, timeout: 30_000 });
  }
}

module.exports = { WbClient };
