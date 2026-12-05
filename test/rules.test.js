'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluate, burnRate } = require('../src/watch/rules');

const CFG = {
  lowCreditThreshold: 100,
  etaHours: 12,
  lowHealthyRatio: 0.34,
  burnWindowHours: 6,
  silenceMinutes: 30,
  criticalSilenceMinutes: 5,
};

function status(accounts, extra = {}) {
  const healthy = accounts.filter((a) => !a.disabled && !a.cooling).length;
  return { total: accounts.length, healthy, accounts, ...extra };
}

const types = (evts) => evts.map((e) => e.type);

test('空池告警：只记时间线，不打扰用户', () => {
  const evts = evaluate({ prev: null, cur: status([]), cfg: CFG, history: {} });
  assert.deepStrictEqual(types(evts), ['pool_empty']);
  assert.strictEqual(evts[0].severity, 'info');
  assert.strictEqual(evts[0].silent, true);
});

test('全池不可用是 critical', () => {
  const a = { uid: 'u1', credits: 0, disabled: false, cooling: true, cool_kind: 'soft_rate' };
  const b = { uid: 'u2', credits: 0, disabled: true, disabled_reason: '12153 session dead' };
  const evts = evaluate({ prev: null, cur: status([a, b]), cfg: CFG, history: {} });
  const down = evts.find((e) => e.type === 'pool_down');
  assert.ok(down, '应产出 pool_down');
  assert.strictEqual(down.severity, 'critical');
});

test('429 软冷却只在新进入冷却时告警一次', () => {
  const cur = status([{ uid: 'u1', credits: 500, cooling: true, cool_kind: 'soft_rate', cool_remaining_sec: 600, soft_streak: 2 }]);
  const first = evaluate({ prev: null, cur, cfg: CFG, history: {} });
  assert.ok(types(first).includes('account_rate_limited'));

  // 同一状态再跑一轮：prev 已处于 cooling，不应重复产出
  const second = evaluate({ prev: cur, cur, cfg: CFG, history: {} });
  assert.ok(!types(second).includes('account_rate_limited'));
});

test('402 余额不足识别为 hard_credit 并给出次日 04:00 说明', () => {
  const cur = status([{ uid: 'u1', credits: 3, cooling: true, cool_kind: 'hard_credit', cool_remaining_sec: 3600 }]);
  const evts = evaluate({ prev: null, cur, cfg: CFG, history: {} });
  const e = evts.find((x) => x.type === 'account_credit_depleted');
  assert.ok(e);
  assert.match(e.detail, /次日 04:00/);
});

test('低于阈值与清零是两种不同事件（均已查过余额）', () => {
  const low = evaluate({ prev: null, cur: status([{ uid: 'u1', credits: 50, credits_total: 1000 }]), cfg: CFG, history: {} });
  assert.ok(types(low).includes('account_credit_low'));

  const zero = evaluate({ prev: null, cur: status([{ uid: 'u1', credits: 0, credits_total: 1000 }]), cfg: CFG, history: {} });
  assert.ok(types(zero).includes('account_credit_empty'));
  assert.ok(!types(zero).includes('account_credit_low'));
});

test('未查询余额时的初始 0 不误报清零或低积分', () => {
  const unknown = status([{ uid: 'u1', credits: 0, credits_total: 0 }]);
  const first = evaluate({ prev: null, cur: unknown, cfg: CFG, history: {} });
  assert.ok(!types(first).includes('account_credit_empty'));
  assert.ok(!types(first).includes('account_credit_low'));

  // 查到余额后回升，也不该产生恢复噪音（因为从未报过清零）
  const back = status([{ uid: 'u1', credits: 781, credits_total: 1000 }]);
  const second = evaluate({ prev: unknown, cur: back, cfg: CFG, history: {} });
  assert.ok(!types(second).includes('account_credit_recovered'));
});

test('已确认清零后回升会发出积分恢复通知', () => {
  const empty = status([{ uid: 'u1', credits: 0, credits_total: 1000 }]);
  const back = status([{ uid: 'u1', credits: 781, credits_total: 1000 }]);
  const evts = evaluate({ prev: empty, cur: back, cfg: CFG, history: {} });
  const r = evts.find((e) => e.type === 'account_credit_recovered');
  assert.ok(r);
  assert.match(r.detail, /781/);
});

test('session 失效与普通禁用区分', () => {
  const dead = evaluate({
    prev: status([{ uid: 'u1', credits: 100 }]),
    cur: status([{ uid: 'u1', credits: 100, disabled: true, disabled_reason: '12153 session dead' }]),
    cfg: CFG,
    history: {},
  });
  const e = dead.find((x) => x.type === 'account_session_dead');
  assert.ok(e);
  assert.match(e.detail, /重新走一次登录/);

  const plain = evaluate({
    prev: status([{ uid: 'u2', credits: 100 }]),
    cur: status([{ uid: 'u2', credits: 100, disabled: true, disabled_reason: 'manual' }]),
    cfg: CFG,
    history: {},
  });
  assert.ok(types(plain).includes('account_disabled'));
});

test('禁用账号不再重复判定余额，避免一号多告警', () => {
  const cur = status([{ uid: 'u1', credits: 0, disabled: true, disabled_reason: 'manual' }]);
  const evts = evaluate({ prev: status([{ uid: 'u1', credits: 10 }]), cur, cfg: CFG, history: {} });
  assert.ok(types(evts).includes('account_disabled'));
  assert.ok(!types(evts).includes('account_credit_empty'));
});

test('恢复事件', () => {
  const prev = status([{ uid: 'u1', credits: 10, cooling: true, cool_kind: 'soft_rate' }]);
  const cur = status([{ uid: 'u1', credits: 10 }]);
  const evts = evaluate({ prev, cur, cfg: CFG, history: {} });
  assert.ok(types(evts).includes('account_recovered'));
});

test('burnRate 只在纯消耗时给斜率', () => {
  const now = Date.now();
  const points = [
    { t: now - 3 * 3600_000, credits: 1000 },
    { t: now - 2 * 3600_000, credits: 800 },
    { t: now, credits: 400 },
  ];
  const r = burnRate(points, 6, now);
  assert.ok(r);
  assert.ok(Math.abs(r.rate - 200) < 1, `rate=${r.rate}`);

  const refill = [
    { t: now - 3 * 3600_000, credits: 100 },
    { t: now, credits: 900 },
  ];
  assert.strictEqual(burnRate(refill, 6, now), null);
});

test('预测耗尽时间触发提前告警', () => {
  const now = Date.now();
  const history = {
    u1: [
      { t: now - 4 * 3600_000, credits: 1200 },
      { t: now - 6 * 60_000, credits: 300 },
    ],
  };
  const cur = status([{ uid: 'u1', credits: 300 }]);
  const evts = evaluate({ prev: null, cur, cfg: CFG, history, now });
  const e = evts.find((x) => x.type === 'account_burn_eta');
  assert.ok(e, `实际事件：${types(evts)}`);
  assert.match(e.title, /小时后耗尽/);
});

test('可用账号占比过低提示', () => {
  const accounts = [
    { uid: 'u1', credits: 100 },
    { uid: 'u2', credits: 100, cooling: true, cool_kind: 'soft_rate' },
    { uid: 'u3', credits: 100, disabled: true },
  ];
  const evts = evaluate({ prev: null, cur: status(accounts), cfg: CFG, history: {} });
  assert.ok(types(evts).includes('pool_thin'));
});

test('空池持续时不重复报，也不误报全池不可用', () => {
  const empty = status([]);
  const evts = evaluate({ prev: empty, cur: empty, cfg: CFG, history: {} });
  assert.deepStrictEqual(types(evts), []);
});
