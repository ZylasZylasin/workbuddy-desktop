'use strict';
// mailer.js 用 nodemailer 发告警邮件与日报。
// 正文一律 HTML（内联样式 + table 布局，兼容 Outlook / QQ / 163 / Gmail），
// 同时附纯文本备选，构成 multipart/alternative，避免客户端只显示原始标签。
const nodemailer = require('nodemailer');

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif";
const COLORS = {
  critical: { bar: '#dc2626', soft: '#fef2f2', label: '严重' },
  warn: { bar: '#d97706', soft: '#fffbeb', label: '警告' },
  info: { bar: '#2563eb', soft: '#eff6ff', label: '提示' },
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stamp(e) {
  const d = new Date(e.at || Date.now());
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN');
}

function transporterFor(smtp, password) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port) || 465,
    secure: !!smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: password } : undefined,
    connectionTimeout: 12_000,
    greetingTimeout: 12_000,
    socketTimeout: 20_000,
  });
}

// ── HTML 组件 ────────────────────────────────────────────

function badge(label, color) {
  return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${color};color:#fff;font-size:11px;font-weight:600;line-height:1.5;vertical-align:2px;margin-right:8px;">${esc(label)}</span>`;
}

function statCard(label, value, color) {
  return `<td width="33.3%" valign="top" style="padding:0 5px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;border-radius:8px;">
      <tr><td style="padding:13px 8px;text-align:center;">
        <div style="font-family:${FONT};font-size:21px;font-weight:700;line-height:1.3;color:${color || '#111827'};">${esc(value)}</div>
        <div style="font-family:${FONT};font-size:11px;line-height:1.5;color:#6b7280;margin-top:3px;">${esc(label)}</div>
      </td></tr>
    </table>
  </td>`;
}

function statsRow(cards) {
  return `<tr><td style="padding:16px 24px 4px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${cards.join('')}</tr></table>
  </td></tr>`;
}

function eventCard(e) {
  const c = COLORS[e.severity] || COLORS.info;
  return `<tr><td style="padding:7px 24px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-left:4px solid ${c.bar};border-radius:8px;">
      <tr><td style="padding:13px 15px;">
        <div style="font-family:${FONT};font-size:14px;font-weight:600;line-height:1.5;color:#111827;">
          ${badge(c.label, c.bar)}${esc(e.title)}
        </div>
        <div style="font-family:${FONT};font-size:13px;line-height:1.7;color:#4b5563;margin-top:8px;">${esc(e.detail)}</div>
        <div style="font-family:${FONT};font-size:11px;line-height:1.5;color:#9ca3af;margin-top:9px;">${esc(stamp(e))} · ${esc(e.type || '')}</div>
      </td></tr>
    </table>
  </td></tr>`;
}

function wrap(inner, subtitle) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;padding:0;background:#f4f5f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;">
        <tr><td style="background:#111827;padding:20px 24px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="font-family:${FONT};font-size:17px;font-weight:700;line-height:1.4;color:#ffffff;">WorkBuddy Desktop</td>
            <td align="right" style="font-family:${FONT};font-size:12px;line-height:1.5;color:#9ca3af;">${esc(subtitle)}</td>
          </tr></table>
        </td></tr>
        <tr><td style="height:3px;background:#6366f1;font-size:0;line-height:0;">&nbsp;</td></tr>
        ${inner}
        <tr><td style="padding:15px 24px;background:#fafafa;border-top:1px solid #eeeeee;font-family:${FONT};font-size:11px;line-height:1.7;color:#9ca3af;">
          本邮件由 WorkBuddy Desktop 自动发送，请勿直接回复。<br/>
          相同事件在静默期内不会重复推送，可在程序「告警」页查看完整时间线。
        </td></tr>
      </table>
    </td></tr>
  </table>
  </body></html>`;
}

function renderEvents(events, summary) {
  const counts = events.reduce((m, e) => ({ ...m, [e.severity]: (m[e.severity] || 0) + 1 }), {});
  const head = statsRow([
    statCard('事件总数', events.length, '#111827'),
    statCard('严重', counts.critical || 0, '#dc2626'),
    statCard('警告', counts.warn || 0, '#d97706'),
  ]) + `<tr><td style="padding:10px 24px 2px;">
    <div style="font-family:${FONT};font-size:13px;line-height:1.7;color:#374151;">
      ${counts.info ? `另有 <b>${counts.info}</b> 条提示 ` : ''}
      ${summary ? `<span style="color:#6b7280;">${esc(summary)}</span>` : ''}
    </div>
  </td></tr>`;
  return wrap(head + events.map(eventCard).join('') + '<tr><td style="height:8px;"></td></tr>', '账号池告警');
}

function statusCell(a) {
  const disabled = !!a.disabled;
  const cooling = !!a.cooling;
  const paused = !!a.paused;
  const label = disabled ? '禁用' : cooling ? '冷却中' : paused ? '暂停' : '可用';
  // 邮件客户端对 8 位 hex / rgba 支持不一致，徽章一律用「浅底 + 深字」的 6 位色
  const theme = disabled || cooling
    ? { bg: '#fee2e2', fg: '#b91c1c' }
    : paused
      ? { bg: '#fef3c7', fg: '#b45309' }
      : { bg: '#d1fae5', fg: '#047857' };
  return `<span style="display:inline-block;padding:2px 7px;border-radius:4px;background:${theme.bg};color:${theme.fg};font-size:11px;font-weight:600;">${label}</span>`;
}

function accountRow(a) {
  const name = esc(a.nickname || String(a.uid || '').slice(0, 10));
  const credits = Number(a.credits || 0).toLocaleString('zh-CN');
  return `<tr>
    <td style="padding:10px 12px;border-bottom:1px solid #f3f4f6;font-family:${FONT};font-size:13px;line-height:1.4;color:#111827;">${name}</td>
    <td align="right" style="padding:10px 12px;border-bottom:1px solid #f3f4f6;font-family:${FONT};font-size:13px;line-height:1.4;color:#111827;">${credits}</td>
    <td align="right" style="padding:10px 12px;border-bottom:1px solid #f3f4f6;">${statusCell(a)}</td>
    <td style="padding:10px 12px;border-bottom:1px solid #f3f4f6;font-family:${FONT};font-size:11px;line-height:1.4;color:#9ca3af;">${esc(a.realm || '')}</td>
  </tr>`;
}

function renderDailyReport({ accounts = [], healthy = 0, total = 0, daysUsage, events = 0 }) {
  const inner = statsRow([
    statCard('可用账号', `${healthy}/${total}`, '#059669'),
    statCard('近 24h 消耗', daysUsage == null ? '—' : Number(daysUsage).toLocaleString('zh-CN'), '#2563eb'),
    statCard('今日事件', events, '#111827'),
  ]) + `<tr><td style="padding:12px 24px 20px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #f0f1f3;border-radius:8px;">
      <tr style="background:#f9fafb;">
        <td style="padding:9px 12px;font-family:${FONT};font-size:11px;font-weight:600;color:#6b7280;">账号</td>
        <td align="right" style="padding:9px 12px;font-family:${FONT};font-size:11px;font-weight:600;color:#6b7280;">积分</td>
        <td align="right" style="padding:9px 12px;font-family:${FONT};font-size:11px;font-weight:600;color:#6b7280;">状态</td>
        <td style="padding:9px 12px;font-family:${FONT};font-size:11px;font-weight:600;color:#6b7280;">域</td>
      </tr>
      ${accounts.map(accountRow).join('') || `<tr><td colspan="4" style="padding:18px;text-align:center;font-family:${FONT};font-size:13px;color:#9ca3af;">暂无账号</td></tr>`}
    </table>
  </td></tr>`;
  return wrap(inner, '每日运行日报');
}

function renderTest() {
  const inner = `<tr><td style="padding:22px 24px 8px;">
      <div style="font-family:${FONT};font-size:16px;font-weight:700;line-height:1.5;color:#111827;">SMTP 配置可用</div>
      <div style="font-family:${FONT};font-size:13px;line-height:1.8;color:#4b5563;margin-top:8px;">
        这封测试邮件发送成功，说明账号池告警通道已经打通。<br/>
        之后遇到限流、余额不足、授权失效、全池不可用等情况，会按静默期规则推送到这个邮箱。
      </div>
    </td></tr>
    ${eventCard({ severity: 'warn', title: '这是一封示例告警', detail: '真实告警会显示触发账号、当前值与处理建议。', type: 'sample', at: Date.now() })}
    <tr><td style="height:14px;"></td></tr>`;
  return wrap(inner, '告警通道测试');
}

// ── 纯文本兜底 ────────────────────────────────────────────

function eventsToText(events, summary) {
  const lines = ['WorkBuddy Desktop · 账号池告警'];
  if (summary) lines.push(summary);
  for (const e of events) {
    const c = COLORS[e.severity] || COLORS.info;
    lines.push(`【${c.label}】${e.title}\n${e.detail}\n${stamp(e)} · ${e.type || ''}`);
  }
  lines.push('—— 本邮件由 WorkBuddy Desktop 自动发送 ——');
  return lines.join('\n\n');
}

function reportToText({ accounts = [], healthy = 0, total = 0, daysUsage, events = 0 }) {
  const lines = [
    'WorkBuddy Desktop · 每日运行日报',
    `可用账号 ${healthy}/${total}`,
    daysUsage == null ? '' : `近 24h 消耗 ${daysUsage} 积分`,
    `今日事件 ${events} 条`,
    '',
    ...accounts.map((a) => `${a.nickname || a.uid} | ${a.credits} 积分 | ${a.disabled ? '禁用' : a.cooling ? '冷却中' : a.paused ? '暂停' : '可用'}`),
    '—— 本邮件由 WorkBuddy Desktop 自动发送 ——',
  ];
  return lines.filter((x) => x !== '').join('\n');
}

class Mailer {
  constructor(settings) {
    this.settings = settings;
  }

  ready() {
    const s = this.settings.get('smtp');
    return !!(s.enabled && s.host && (s.to || '').trim());
  }

  recipients() {
    const to = String(this.settings.get('smtp').to || '');
    return to.split(/[,;\s]+/).filter(Boolean);
  }

  async send({ subject, html, text }) {
    const smtp = this.settings.get('smtp');
    if (!this.ready()) throw new Error('SMTP 未启用或收件人为空');
    const tx = transporterFor(smtp, this.settings.smtpPassword());
    const from = smtp.from || smtp.user;
    if (!from) throw new Error('发件人为空');
    await tx.sendMail({ from, to: this.recipients(), subject, html, text: text || '' });
  }

  async sendEvents(events, summary) {
    const worst = events.some((e) => e.severity === 'critical') ? '严重' : '警告';
    const subject = `[WorkBuddy ${worst}] ${events.length} 条告警 · ${events[0].title}`;
    await this.send({ subject, html: renderEvents(events, summary), text: eventsToText(events, summary) });
  }

  async sendDailyReport(payload) {
    await this.send({
      subject: `[WorkBuddy 日报] 可用 ${payload.healthy}/${payload.total} 账号`,
      html: renderDailyReport(payload),
      text: reportToText(payload),
    });
  }

  async verify() {
    const smtp = this.settings.get('smtp');
    const tx = transporterFor(smtp, this.settings.smtpPassword());
    return tx.verify();
  }

  async sendTest() {
    await this.send({
      subject: '[WorkBuddy] 测试邮件',
      html: renderTest(),
      text: 'WorkBuddy Desktop SMTP 配置可用。之后告警会以 HTML 邮件推送到这个邮箱。',
    });
  }
}

module.exports = { Mailer, renderEvents, renderDailyReport, renderTest, eventsToText };
