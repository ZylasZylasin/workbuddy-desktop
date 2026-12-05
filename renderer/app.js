'use strict';
// 渲染层：不做业务判断，只负责把主进程给的状态画出来、把用户操作发回去。
const $ = (id) => document.getElementById(id);
const api = window.wbapi;

let S = { settings: null, status: null, timeline: [], info: null, sidecar: { state: 'stopped' } };

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');
const fmtTime = (t) => {
  if (!t) return '—';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '—';
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
};

// ── 启动 ─────────────────────────────────────────────
async function init() {
  S.info = await api.info();
  S.settings = await api.getSettings();
  S.timeline = await api.timeline();

  $('ver').textContent = `v${S.info.version}`;
  $('pDataDir').value = S.info.dataDir || '';
  $('pSidecar').value = S.info.sidecar || '';
  $('pRuntime').textContent = S.info.runtimeDir || '—';
  $('pVersion').textContent = `WorkBuddy Desktop v${S.info.version} · Zylas · ${S.info.platform}`;

  fillSettings();
  renderTimeline();

  bindTabs();
  bindActions();
  bindEvents();

  const st = await api.refresh();
  applyStatus(st);

  // 事件可能早于监听注册（主进程在窗口创建后立刻拉起网关），这里补一次真实状态，
  // 再用低频轮询兜底，避免首屏永远停在「未启动」。
  const sc = await api.sidecarState();
  S.sidecar = sc;
  setGateway(sc.state);
  setInterval(async () => {
    try {
      const now = await api.sidecarState();
      if (now.state !== S.sidecar.state) {
        S.sidecar = now;
        setGateway(now.state);
        if (now.state === 'ready') api.refresh().then(applyStatus);
      }
    } catch { /* 主进程重启时忽略 */ }
  }, 4000);
}

function bindTabs() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });
}

function bindEvents() {
  api.onStatus((payload) => {
    if (payload.ok) applyStatus(payload);
    else applyOffline(payload);
  });
  api.onSidecar((s) => {
    S.sidecar = s;
    setGateway(s.state);
  });
  api.onSidecarLog(({ level, line }) => appendLog(level, line));
  api.onEvents(() => api.stats().then(renderStats));
  api.onTimeline((list) => {
    S.timeline = list;
    renderTimeline();
    api.stats().then(renderStats);
  });
  api.onMail((info) => {
    if (info.kind === 'daily') {
      msg(info.ok ? '日报已发送' : `日报发送失败：${info.error}`, info.ok);
    } else if (info.ok) {
      msg(`邮件已发送（${info.count} 条事件）`, true);
    } else {
      msg(`邮件发送失败：${info.error}`, false);
    }
  });
  api.onLogin((r) => {
    if (r.ok) {
      msg(`账号已添加：${r.nickname || r.uid}`, true);
      api.refresh().then(applyStatus);
    } else {
      msg(r.error || '登录失败', false);
    }
  });
}

// ── 设置回填 ─────────────────────────────────────────
function fillSettings() {
  const s = S.settings;
  const a = s.alerts;
  $('fLowCredit').value = a.lowCreditThreshold;
  $('fEtaHours').value = a.etaHours;
  $('fBurnWindow').value = a.burnWindowHours;
  $('fRatio').value = a.lowHealthyRatio;
  $('fSilence').value = a.silenceMinutes;
  $('fSilenceCritical').value = a.criticalSilenceMinutes;
  $('fPoll').value = a.pollSeconds;
  $('cEnabled').checked = !!a.enabled;
  $('cDesktop').checked = !!s.channels.desktop;
  $('cMail').checked = !!s.channels.mail;

  const m = s.smtp;
  $('sHost').value = m.host || '';
  $('sPort').value = m.port || 465;
  $('sUser').value = m.user || '';
  $('sFrom').value = m.from || '';
  $('sTo').value = m.to || '';
  $('sSecure').checked = !!m.secure;
  $('sEnabled').checked = !!m.enabled;
  $('smtpHint').textContent = m.hasPassword ? '已保存密码（留空不修改）' : '未设置密码';

  $('dEnabled').checked = !!s.dailyReport.enabled;
  $('dHour').value = s.dailyReport.hour;

  $('pPort').value = s.port;
  $('pAutoStart').checked = !!s.autoStart;
  $('pMinimize').checked = !!s.minimizeToTray;

  renderMailKpi();
}

// ── 状态渲染 ─────────────────────────────────────────
function applyStatus(st) {
  if (!st || st.ok === false) return applyOffline(st || {});
  S.status = st;
  const accounts = st.accounts || [];
  const total = st.total ?? accounts.length;
  const healthy = st.healthy ?? 0;

  $('poolHealthy').textContent = healthy;
  $('poolTotal').textContent = `/ ${total}`;
  $('lastUpdate').textContent = `更新于 ${new Date().toLocaleTimeString('zh-CN')}`;
  setGateway('ready');

  const credits = accounts.reduce((sum, a) => sum + (Number(a.credits) || 0), 0);
  $('kpiCredits').textContent = fmtNum(credits);
  $('kpiCreditsSub').textContent = `${accounts.length} 个账号合计`;

  const bad = accounts.filter((a) => a.disabled || a.cooling).length;
  $('kpiCooling').textContent = bad;
  $('statusHint').textContent = total ? `${healthy} 可用 · ${bad} 冷却/禁用 · ${total - healthy - bad} 暂停` : '';

  renderTable(accounts, total);
  renderCards(accounts);
  api.stats().then(renderStats);
  renderMailKpi();
}

function applyOffline(payload) {
  $('gwText').textContent = payload.error ? '网关无响应' : '网关未就绪';
  $('gwDot').className = 'dot err';
  $('lastUpdate').textContent = payload.error ? `失败 ${payload.failStreak || 1} 次` : '—';
}

function setGateway(state) {
  const map = {
    ready: ['ok', '网关运行中'],
    starting: ['warn', '网关启动中…'],
    stopped: ['', '网关已停止'],
    crashed: ['err', '网关已崩溃'],
    missing: ['err', '缺少 wb2api.exe'],
  };
  const [cls, text] = map[state] || ['', state];
  $('gwDot').className = `dot ${cls}`;
  $('gwText').textContent = text;
}

function statusTag(a) {
  if (a.disabled) return ['err', '已禁用'];
  if (a.cooling) {
    if (a.cool_kind === 'hard_credit') return ['err', '余额不足'];
    if (a.cool_kind === 'breaker') return ['err', '熔断'];
    return ['warn', '限流中'];
  }
  if (a.paused) return ['mute', '已暂停'];
  return ['ok', '可用'];
}

function renderTable(accounts, total) {
  const tbody = $('accountRows');
  if (!accounts.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty">账号池是空的 —— 点右上角「添加账号」，走官方授权流程登录一个 WorkBuddy 账号。</td></tr>`;
    return;
  }
  tbody.innerHTML = accounts
    .map((a) => {
      const [cls, text] = statusTag(a);
      const totalC = Number(a.credits_total) || 0;
      const pct = totalC > 0 ? Math.min(100, Math.round((a.credits / totalC) * 100)) : 0;
      return `<tr>
        <td>
          <div class="acct-name">
            <div class="avatar">${esc((a.nickname || a.uid || '?').slice(0, 1).toUpperCase())}</div>
            <div class="acct-meta">
              <b>${esc(a.nickname || '未命名账号')}</b>
              <span>${esc((a.uid || '').slice(0, 12))}</span>
            </div>
          </div>
        </td>
        <td class="r credits">${fmtNum(a.credits)}</td>
        <td class="r">
          ${totalC > 0
            ? `<span class="bar"><i style="width:${pct}%"></i></span><em class="pct">${pct}%</em>`
            : '<span style="color:var(--txt-3)">—</span>'}
        </td>
        <td><span class="tag ${cls}" title="${esc(a.disabled_reason || '')}">${text}</span></td>
        <td><span class="tag mute">${esc((a.realm || 'cn').toUpperCase())}${a.enterprise ? ' 企业' : ''}</span></td>
        <td style="color:var(--txt-3);font-size:11.5px">${fmtTime(a.last_success)}</td>
      </tr>`;
    })
    .join('');
}

function renderCards(accounts) {
  const box = $('accountCards');
  if (!accounts.length) {
    box.innerHTML = '<div class="empty">暂无账号，点「添加账号」用官方授权流程登录。</div>';
    return;
  }
  box.innerHTML = accounts
    .map((a) => {
      const [cls, text] = statusTag(a);
      const cardCls = a.disabled ? 'dead' : a.cooling ? 'cool' : '';
      const remain = a.cool_remaining_sec ? ` · 剩 ${Math.round(a.cool_remaining_sec / 60)} 分钟` : '';
      const dis = a.disabled ? 'disabled' : '';
      return `<div class="acct-card ${cardCls}">
        <div class="acct-top">
          <div class="acct-name">
            <div class="avatar">${esc((a.nickname || a.uid || '?').slice(0, 1).toUpperCase())}</div>
            <div class="acct-meta">
              <b>${esc(a.nickname || '未命名账号')}</b>
              <span>${esc((a.uid || '').slice(0, 16))}</span>
            </div>
          </div>
          <span class="tag ${cls}">${text}${remain}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;">
          <span style="font-size:11.5px;color:var(--txt-3)">剩余积分</span>
          <span class="credits" style="font-size:18px">${fmtNum(a.credits)}</span>
        </div>
        ${a.disabled_reason ? `<div style="font-size:11px;color:#f87171;">${esc(a.disabled_reason)}</div>` : ''}
        <div class="acct-actions">
          <button class="linkbtn" data-act="checkin" data-uid="${esc(a.uid)}" ${dis}>签到</button>
          <button class="linkbtn" data-act="balance" data-uid="${esc(a.uid)}" ${dis}>查余额</button>
          ${
            a.disabled
              ? `<button class="linkbtn" data-act="revive" data-uid="${esc(a.uid)}">复活</button>`
              : `<button class="linkbtn danger" data-act="disable" data-uid="${esc(a.uid)}">禁用</button>`
          }
        </div>
      </div>`;
    })
    .join('');

  box.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { act, uid } = btn.dataset;
      btn.disabled = true;
      try {
        const r = await api.accountAction(uid, act);
        if (!r || !r.ok) msg(`操作失败：${(r && r.error) || '网关未返回结果'}`, false);
        else {
          msg(`${act === 'balance' ? '余额已刷新' : act === 'checkin' ? '签到已完成' : '操作完成'}`, true);
          api.refresh().then(applyStatus);
        }
      } catch (err) {
        msg(`操作失败：${err && err.message ? err.message : err}`, false);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderStats(counters) {
  if (!counters) return;
  $('kpiEvents').textContent = counters.total || 0;
  $('kpiEventsSub').textContent = `${counters.suppressed || 0} 条被静默 · ${counters.mailed || 0} 封邮件`;
}

function renderMailKpi() {
  const m = S.settings && S.settings.smtp;
  if (!m) return;
  const on = m.enabled && m.host && (m.to || '').trim();
  $('kpiMail').textContent = on ? '已启用' : m.host ? '未启用' : '未配置';
  $('kpiMail').style.color = on ? '#34d399' : m.host ? '#fbbf24' : 'var(--txt-3)';
  $('kpiMailSub').textContent = on ? String(m.to).split(/[,;\s]+/)[0] : 'SMTP 状态';
}

function renderTimeline() {
  const box = $('timeline');
  if (!S.timeline.length) {
    box.innerHTML = '<div class="empty">暂无事件</div>';
    return;
  }
  box.innerHTML = S.timeline
    .map((e) => {
      const t = new Date(e.at || Date.now());
      return `<div class="tl-item ${esc(e.severity)}">
        <div class="tl-time">${t.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</div>
        <div class="tl-body"><b>${esc(e.title)}</b><p>${esc(e.detail)}</p></div>
      </div>`;
    })
    .join('');
}

function appendLog(level, line) {
  const box = $('logbox');
  const cls = level === 'error' ? '#f87171' : level === 'warn' ? '#fbbf24' : '#8b93a1';
  const time = new Date().toLocaleTimeString('zh-CN');
  box.insertAdjacentHTML('beforeend', `<span style="color:#4b5563">${time}</span> <span style="color:${cls}">${esc(line)}</span>\n`);
  if (box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight;
  const lines = box.textContent.split('\n');
  if (lines.length > 400) box.textContent = lines.slice(-300).join('\n');
}

function msg(text, ok) {
  // 操作反馈必须出现在任何页面都看得见的顶栏；告警页的 mailMsg 只作为镜像同步。
  for (const id of ['toastMsg', 'mailMsg']) {
    const el = $(id);
    if (!el) continue;
    const base = id === 'toastMsg' ? 'top-msg' : 'inline-msg';
    el.textContent = text || '';
    el.className = `${base} ${ok ? 'ok' : text ? 'err' : ''}`.trim();
    if (text) {
      setTimeout(() => {
        if (el.textContent === text) { el.textContent = ''; el.className = base; }
      }, 6000);
    }
  }
}

// ── 操作绑定 ─────────────────────────────────────────
function bindActions() {
  const refresh = async () => {
    $('btnRefresh').disabled = true;
    applyStatus(await api.refresh());
    $('btnRefresh').disabled = false;
  };
  $('btnRefresh').addEventListener('click', refresh);
  $('btnOpenPanel').addEventListener('click', () => api.openPanel());

  const add = async (realm) => {
    const r = await api.startLogin(realm);
    if (!r.ok) msg(r.error || '无法发起登录', false);
    else msg('已打开登录窗口，请在窗口内完成登录', true);
  };
  $('btnAdd').addEventListener('click', () => add('cn'));

  const bulk = async (btn, call, okText, failText) => {
    btn.disabled = true;
    try {
      const r = await call();
      msg(r && r.ok ? okText : `${failText}：${(r && r.error) || '网关未返回结果'}`, !!(r && r.ok));
    } catch (err) {
      msg(`${failText}：${err && err.message ? err.message : err}`, false);
    } finally {
      btn.disabled = false;
    }
    api.refresh().then(applyStatus);
  };
  $('btnCheckinAll').addEventListener('click', (e) => bulk(e.currentTarget, api.checkinAll, '已发起全部签到', '签到失败'));
  $('btnBalanceAll').addEventListener('click', (e) => bulk(e.currentTarget, api.balanceAll, '已刷新全部余额', '刷新失败'));

  $('btnSaveAlerts').addEventListener('click', () => saveAlerts());
  $('btnSaveSettings').addEventListener('click', () => saveRun());

  $('btnVerify').addEventListener('click', async (e) => {
    await saveAlerts(true);
    e.target.disabled = true;
    const r = await api.verifyMail();
    e.target.disabled = false;
    msg(r.ok ? 'SMTP 连接正常' : `连接失败：${r.error}`, r.ok);
  });

  $('btnTestMail').addEventListener('click', async (e) => {
    await saveAlerts(true);
    e.target.disabled = true;
    const r = await api.testMail();
    e.target.disabled = false;
    msg(r.ok ? '测试邮件已发出，请查收' : `发送失败：${r.error}`, r.ok);
  });

  $('btnReport').addEventListener('click', async (e) => {
    e.target.disabled = true;
    const r = await api.sendReport();
    e.target.disabled = false;
    if (!r.ok) msg('日报发送失败', false);
  });

  // 网关没起来时，状态条本身就是启动入口，不用去设置页
  $('gwState').addEventListener('click', async () => {
    const st = S.sidecar.state;
    if (st === 'starting') return;
    $('gwText').textContent = st === 'ready' ? '正在重启…' : '正在启动…';
    try {
      await api.restartSidecar();
      msg('网关已启动', true);
      setTimeout(() => api.refresh().then(applyStatus), 1500);
    } catch (err) {
      msg(`启动失败：${err.message}`, false);
    }
  });

  $('btnRestart').addEventListener('click', async (e) => {
    e.target.disabled = true;
    await api.restartSidecar();
    e.target.disabled = false;
    msg('网关已重启', true);
    setTimeout(() => api.refresh().then(applyStatus), 1500);
  });

  $('btnOpenData').addEventListener('click', () => api.openPath(S.info.runtimeDir));
  $('btnGetExe').addEventListener('click', () => api.openExternal('https://github.com/linguo2625469/workbuddy2api-panel/releases/latest'));

  $('btnPickDir').addEventListener('click', async () => {
    const p = await api.pickDir();
    if (p) $('pDataDir').value = p;
  });
  $('btnPickExe').addEventListener('click', async () => {
    const p = await api.pickExe();
    if (p) $('pSidecar').value = p;
  });
  $('btnSavePaths').addEventListener('click', async (e) => {
    const dataDir = $('pDataDir').value.trim();
    const sidecarPath = $('pSidecar').value.trim();
    if (!dataDir) { msg('数据目录不能为空', false); return; }
    e.target.disabled = true;
    try {
      const r = await api.setPaths({ dataDir, sidecarPath });
      if (!r.ok) { msg(`路径设置失败：${r.error}`, false); return; }
      msg(r.changed ? '路径已更新，程序即将重启…' : '路径没有变化', true);
    } catch (err) {
      msg(`路径设置失败：${err.message}`, false);
    } finally {
      e.target.disabled = false;
    }
  });
}

async function saveAlerts(silent) {
  const pass = $('sPass').value;
  const patch = {
    alerts: {
      enabled: $('cEnabled').checked,
      lowCreditThreshold: Number($('fLowCredit').value) || 0,
      etaHours: Number($('fEtaHours').value) || 12,
      burnWindowHours: Number($('fBurnWindow').value) || 6,
      lowHealthyRatio: Number($('fRatio').value) || 0.34,
      silenceMinutes: Number($('fSilence').value) || 30,
      criticalSilenceMinutes: Number($('fSilenceCritical').value) || 5,
      pollSeconds: Number($('fPoll').value) || 15,
    },
    channels: { desktop: $('cDesktop').checked, mail: $('cMail').checked },
    smtp: {
      enabled: $('sEnabled').checked,
      host: $('sHost').value.trim(),
      port: Number($('sPort').value) || 465,
      secure: $('sSecure').checked,
      user: $('sUser').value.trim(),
      from: $('sFrom').value.trim(),
      to: $('sTo').value.trim(),
    },
    dailyReport: { enabled: $('dEnabled').checked, hour: Number($('dHour').value) || 9, minute: 0 },
  };
  S.settings = await api.saveSettings(patch);
  if (pass) {
    S.settings = await api.setSmtpPassword(pass);
    $('sPass').value = '';
  }
  renderMailKpi();
  $('smtpHint').textContent = S.settings.smtp.hasPassword ? '已保存密码（留空不修改）' : '未设置密码';
  if (!silent) msg('告警配置已保存', true);
}

async function saveRun() {
  S.settings = await api.saveSettings({
    port: Number($('pPort').value) || 7863,
    autoStart: $('pAutoStart').checked,
    minimizeToTray: $('pMinimize').checked,
  });
  if (S.settings.needRestart) msg('端口已保存，重启程序后生效', true);
  else msg('设置已保存', true);
}

init().catch((err) => {
  document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;bottom:12px;left:12px;color:#f87171;font-size:12px">初始化失败：${esc(err.message)}</div>`);
});
