'use strict';
// rules.js 纯函数规则引擎：输入「上一轮快照 + 本轮快照 + 余额历史」，输出应当通知的事件。
// 刻意不依赖 electron / fs，方便单测（见 test/rules.test.js）。
//
// 判定口径与上游语义严格对齐：
//   cool_kind = soft_rate    → 429 限流，短冷却，指数退避
//   cool_kind = hard_credit  → 余额不足，硬冷却到次日 04:00
//   cool_kind = breaker      → 连续失败熔断
//   disabled + reason 含 12153 / session → 授权失效，需重新登录

const SEV = { info: 'info', warn: 'warn', critical: 'critical' };

function normAccount(a) {
  return {
    uid: String(a.uid || ''),
    nickname: a.nickname || '',
    credits: Number(a.credits) || 0,
    creditsTotal: Number(a.credits_total) || 0,
    // 上游 credits 是 int64，未查询余额时零值就是 0；credits_total=0 明确表示「未知/查询失败」。
    // 只有确认查过余额，0 才代表真正清零，否则视为数据未就绪，绝不据此告警。
    creditsKnown: Number(a.credits_total) > 0 || Number(a.credits) > 0,
    disabled: !!a.disabled,
    disabledReason: a.disabled_reason || '',
    paused: !!a.paused,
    cooling: !!a.cooling,
    coolKind: a.cool_kind || '',
    coolRemaining: Number(a.cool_remaining_sec) || 0,
    softStreak: Number(a.soft_streak) || 0,
    realm: a.realm || 'cn',
    enterprise: !!a.enterprise,
    rateLimitedModels: Array.isArray(a.rate_limited_models) ? a.rate_limited_models : [],
  };
}

function normalize(status) {
  const accounts = Array.isArray(status && status.accounts) ? status.accounts.map(normAccount) : [];
  const total = Number(status && status.total != null ? status.total : accounts.length) || 0;
  const healthy = Number(status && status.healthy != null ? status.healthy : 0) || 0;
  return { total, healthy, accounts };
}

function label(a) {
  return a.nickname ? `${a.nickname}（${a.uid.slice(0, 8)}）` : a.uid.slice(0, 8);
}

// 用最近 windowHours 的采样估算消耗速率（积分/小时）。
// 只取第一个和最后一个点，避免中途余额刷新带来的回升把斜率算歪。
function burnRate(points, windowHours, now) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const since = now - windowHours * 3600_000;
  const win = points.filter((p) => p.t >= since);
  if (win.length < 2) return null;
  const first = win[0];
  const last = win[win.length - 1];
  const hours = (last.t - first.t) / 3600_000;
  if (hours < 0.2) return null; // 采样跨度太短，斜率不可信
  const drop = first.credits - last.credits;
  if (drop <= 0) return null; // 有回血（签到/补偿），本轮不预测
  return { rate: drop / hours, hours };
}

function evaluate({ prev, cur, cfg, history = {}, now = Date.now() }) {
  const events = [];
  const p = prev ? normalize(prev) : null;
  const c = normalize(cur);
  const prevMap = new Map(p ? p.accounts.map((a) => [a.uid, a]) : []);
  const lowCredit = Number(cfg.lowCreditThreshold ?? 100);
  const etaHours = Number(cfg.etaHours ?? 12);
  const push = (e) => events.push(e);

  // ── 池级 ──────────────────────────────────────────────
  // 只在「上次还有账号」或「首次评估」时记一次，否则 15s 轮询会把空池刷成流水账
  if (c.total === 0 && (!p || p.total > 0)) {
    push({
      type: 'pool_empty',
      severity: SEV.info,
      scope: 'pool',
      // 首次启动必然为空，弹窗和邮件都会变成噪音，只记时间线
      silent: true,
      title: '账号池为空',
      detail: '当前没有任何已登录账号，网关会拒绝所有请求。请在「账号」页添加账号。',
    });
  } else if (c.total > 0 && c.healthy === 0) {
    push({
      type: 'pool_down',
      severity: SEV.critical,
      scope: 'pool',
      title: '全池不可用',
      detail: `${c.total} 个账号全部处于禁用 / 冷却 / 熔断状态，外部请求已无法被接住（/healthz 返回 503）。`,
    });
  } else if (p && p.total > 0 && p.healthy === 0) {
    push({
      type: 'pool_recovered',
      severity: SEV.info,
      scope: 'pool',
      title: '全池已恢复',
      detail: `当前可用账号 ${c.healthy}/${c.total}，服务恢复正常。`,
    });
  }

  const prevRatio = p && p.total > 0 ? p.healthy / p.total : 1;
  const healthyRatio = c.total > 0 ? c.healthy / c.total : 0;
  const ratioLine = Number(cfg.lowHealthyRatio ?? 0.34);
  if (c.total >= 2 && healthyRatio > 0 && healthyRatio <= ratioLine && prevRatio > ratioLine) {
    push({
      type: 'pool_thin',
      severity: SEV.warn,
      scope: 'pool',
      title: '可用账号偏少',
      detail: `仅 ${c.healthy}/${c.total} 个账号可用（${Math.round(healthyRatio * 100)}%）。再少一个就可能全池不可用。`,
    });
  }

  // ── 账号级 ────────────────────────────────────────────
  for (const a of c.accounts) {
    const before = prevMap.get(a.uid);
    const name = label(a);

    if (a.disabled) {
      if (!before || !before.disabled) {
        const sessionDead = /12153|session/i.test(a.disabledReason);
        push({
          type: sessionDead ? 'account_session_dead' : 'account_disabled',
          severity: SEV.critical,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: sessionDead ? `账号授权失效：${name}` : `账号被禁用：${name}`,
          detail: sessionDead
            ? `连续 3 次 session 失效，账号已移出选号池。需要重新走一次登录流程（理由：${a.disabledReason}）。`
            : `账号停止参与选号（理由：${a.disabledReason || '未知'}）。`,
        });
      }
      continue; // 禁用号不再判定余额与限流，避免一个号刷三条告警
    }

    if (a.cooling && (!before || !before.cooling)) {
      const mins = Math.round(a.coolRemaining / 60);
      if (a.coolKind === 'hard_credit') {
        push({
          type: 'account_credit_depleted',
          severity: SEV.warn,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: `余额不足：${name}`,
          detail: `上游返回 402，已硬冷却到次日 04:00（约 ${mins} 分钟），签到回血后自动解冻。剩余积分 ${a.credits}。`,
        });
      } else if (a.coolKind === 'breaker') {
        push({
          type: 'account_breaker',
          severity: SEV.warn,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: `账号熔断：${name}`,
          detail: `连续失败触发熔断，冷却约 ${mins} 分钟（指数退避，封顶 6 小时）。`,
        });
      } else {
        push({
          type: 'account_rate_limited',
          severity: SEV.warn,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: `触发限流：${name}`,
          detail: `429 软冷却约 ${mins} 分钟，连续第 ${a.softStreak || 1} 次（冷却时长按 2 倍指数退避）。已自动切到其他账号。`,
        });
      }
    }

    // 余额不足已经由上面的 hard_credit 事件说清楚了，不再叠加「低积分 / 清零」两条重复告警
    if (a.coolKind === 'hard_credit') continue;

    if (a.rateLimitedModels.length > 0 && (!before || before.rateLimitedModels.length === 0)) {
      const models = a.rateLimitedModels.map((m) => m.model || m.name || '未知模型').join('、');
      push({
        type: 'account_model_locked',
        severity: SEV.info,
        scope: 'account',
        uid: a.uid,
        nickname: a.nickname,
        title: `模型级限流：${name}`,
        detail: `以下模型在该账号上被单独锁定：${models}。其他模型不受影响。`,
      });
    }

    // 只有「已确认查过余额」且确实为 0 才算清零；未查询的初始 0 一律跳过。
    // 另外要求上一轮积分 > 0（明确跌破）或上一轮同样是已确认的 0（持续状态），
    // 避免刚查到 0 又立刻签到回血时把瞬时值当成事实。
    if (a.creditsKnown && a.credits <= 0) {
      const wasEmpty = before && before.creditsKnown && before.credits <= 0;
      if (!before || before.credits > 0 || wasEmpty) {
        push({
          type: 'account_credit_empty',
          severity: SEV.warn,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: `积分已清零：${name}`,
          detail: '该账号余额查询结果为 0，下一次请求可能触发 402 硬冷却；签到回血后会自动解除。',
        });
      }
    } else if (a.creditsKnown && a.credits <= lowCredit && (!before || before.credits > lowCredit)) {
      // 只在「刚跌破阈值」时产出，否则每 15 秒轮询都会重复命中同一状态
      push({
        type: 'account_credit_low',
        severity: SEV.warn,
        scope: 'account',
        uid: a.uid,
        nickname: a.nickname,
        title: `积分低于阈值：${name}`,
        detail: `剩余 ${a.credits} 积分，低于告警阈值 ${lowCredit}。`,
      });
    }

    // 消耗速率预测：剩余积分 / 速率 < etaHours 就提前叫
    const rate = burnRate(history[a.uid], Number(cfg.burnWindowHours ?? 6), now);
    if (rate && rate.rate > 0) {
      const eta = a.credits / rate.rate;
      if (eta > 0 && eta < etaHours) {
        push({
          type: 'account_burn_eta',
          severity: SEV.warn,
          scope: 'account',
          uid: a.uid,
          nickname: a.nickname,
          title: `余额预计 ${eta.toFixed(1)} 小时后耗尽：${name}`,
          detail: `近 ${rate.hours.toFixed(1)} 小时消耗 ${(rate.rate * rate.hours).toFixed(0)} 积分（约 ${rate.rate.toFixed(1)}/小时），剩余 ${a.credits}，按此速率约 ${eta.toFixed(1)} 小时见底。`,
        });
      }
    }

    if (before && (before.disabled || before.cooling) && !a.disabled && !a.cooling) {
      push({
        type: 'account_recovered',
        severity: SEV.info,
        scope: 'account',
        uid: a.uid,
        nickname: a.nickname,
        title: `账号已恢复：${name}`,
        detail: `已重新参与选号，当前积分 ${a.credits}。`,
      });
    }

    // 积分从「已确认的 0」回到正数（签到 / 刷新余额）：主动回执，
    // 否则用户只收到清零告警，再看面板有积分会以为程序算错。
    if (before && before.creditsKnown && before.credits <= 0 && a.creditsKnown && a.credits > 0) {
      push({
        type: 'account_credit_recovered',
        severity: SEV.info,
        scope: 'account',
        uid: a.uid,
        nickname: a.nickname,
        title: `积分已恢复：${name}`,
        detail: `余额已从 0 回升到 ${a.credits}，清零告警解除。`,
      });
    }
  }

  return events;
}

module.exports = { evaluate, normalize, burnRate, SEV };
