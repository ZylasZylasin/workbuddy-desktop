'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Dispatcher } = require('../src/alerts/dispatcher');

function makeSettings(over = {}) {
  const data = {
    alerts: { enabled: true, silenceMinutes: 30, criticalSilenceMinutes: 5, ...(over.alerts || {}) },
    channels: { desktop: true, mail: true, ...(over.channels || {}) },
    dailyReport: { enabled: true },
  };
  return { get: (k) => data[k] };
}

function makeDispatcher(over) {
  const sent = [];
  const notified = [];
  const d = new Dispatcher({
    settings: makeSettings(over),
    mailer: { ready: () => false },
    notify: (e) => notified.push(e),
  });
  d.on('events', (evts) => sent.push(...evts));
  return { d, sent, notified };
}

test('同一事件在静默期内只发一次', () => {
  const { d, sent } = makeDispatcher();
  const evt = { type: 'account_credit_low', severity: 'warn', uid: 'u1', title: 't', detail: 'd' };
  d.dispatch([evt]);
  d.dispatch([evt]);
  d.dispatch([evt]);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(d.counters.suppressed, 2);
});

test('critical 静默期更短', () => {
  const { d } = makeDispatcher({ alerts: { criticalSilenceMinutes: 5 } });
  const e = { type: 'pool_down', severity: 'critical', title: 't', detail: 'd' };
  d.dispatch([e]);
  const firstKey = 'pool_down:pool';
  d.lastSent.set(firstKey, Date.now() - 6 * 60_000); // 6 分钟前发过
  const fresh = d.dispatch([e]);
  assert.strictEqual(fresh.length, 1, '超过 5 分钟应重发');

  d.lastSent.set(firstKey, Date.now() - 4 * 60_000);
  const blocked = d.dispatch([e]);
  assert.strictEqual(blocked.length, 0, '4 分钟内应被静默');
});

test('恢复事件清掉该账号的静默状态，异常可再次上报', () => {
  const { d } = makeDispatcher();
  const low = { type: 'account_credit_low', severity: 'warn', uid: 'u1', title: 't', detail: 'd' };
  d.dispatch([low]);
  d.dispatch([{ type: 'account_recovered', severity: 'info', uid: 'u1', title: 'r', detail: 'd' }]);
  const again = d.dispatch([low]);
  assert.strictEqual(again.length, 1);
});

test('积分恢复事件同样清掉清零告警的静默状态', () => {
  const { d } = makeDispatcher();
  const empty = { type: 'account_credit_empty', severity: 'warn', uid: 'u1', title: 't', detail: 'd' };
  d.dispatch([empty]);
  assert.strictEqual(d.dispatch([empty]).length, 0, '静默期内应被拦下');
  d.dispatch([{ type: 'account_credit_recovered', severity: 'info', uid: 'u1', title: 'r', detail: 'd' }]);
  assert.strictEqual(d.dispatch([empty]).length, 1, '积分回升后应能再次上报');
});

test('时间线只记真正发出去的，重复事件不刷屏', () => {
  const { d } = makeDispatcher();
  const evt = { type: 'account_rate_limited', severity: 'warn', uid: 'u1', title: 't', detail: 'd' };
  d.dispatch([evt]);
  d.dispatch([evt]);
  assert.strictEqual(d.timeline.length, 1);
  assert.strictEqual(d.counters.total, 2, '计数仍应按实际发生累加');
  assert.strictEqual(d.counters.suppressed, 1);
});

test('关闭告警后不推送但仍记时间线', () => {
  const { d, notified } = makeDispatcher({ alerts: { enabled: false } });
  const evt = { type: 'pool_down', severity: 'critical', title: 't', detail: 'd' };
  d.dispatch([evt]);
  assert.strictEqual(notified.length, 0);
  assert.strictEqual(d.timeline.length, 1);
});

test('桌面通知一轮最多 3 条，多余合并成摘要', () => {
  const { d, notified } = makeDispatcher();
  const evts = [1, 2, 3, 4, 5].map((i) => ({
    type: `x${i}`, severity: 'warn', uid: `u${i}`, title: `t${i}`, detail: 'd',
  }));
  d.dispatch(evts);
  assert.strictEqual(notified.length, 4); // 3 条 + 1 条摘要
  assert.strictEqual(notified[3].type, 'digest');
  assert.match(notified[3].title, /另有 2 条/);
});
