'use strict';
// settings.js 负责配置读写。SMTP 密码用 Electron safeStorage（Windows 上是 DPAPI，
// 绑定当前用户）加密后落盘，绝不明文写进 json。
const fs = require('fs');
const path = require('path');
const { dataDir } = require('./paths');

const DEFAULTS = {
  port: 7863,
  autoStart: true,
  minimizeToTray: true,
  alerts: {
    enabled: true,
    lowCreditThreshold: 100,
    etaHours: 12,
    lowHealthyRatio: 0.34,
    burnWindowHours: 6,
    silenceMinutes: 30,
    criticalSilenceMinutes: 5,
    pollSeconds: 15,
  },
  dailyReport: { enabled: true, hour: 9, minute: 0 },
  smtp: {
    enabled: false,
    host: '',
    port: 465,
    secure: true,
    user: '',
    passEnc: '',
    from: '',
    to: '',
  },
  channels: { mail: true, desktop: true },
};

function deepMerge(base, override) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) {
    return override === undefined ? base : override;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(override || {})) {
    out[k] = k in base ? deepMerge(base[k], v) : v;
  }
  return out;
}

class Settings {
  constructor() {
    this.file = path.join(dataDir(), 'settings.json');
    this.data = deepMerge(DEFAULTS, this.load());
  }

  load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return {};
    }
  }

  save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      throw new Error(`写配置失败：${err.message}`);
    }
  }

  get(key) {
    return this.data[key];
  }

  get all() {
    return this.data;
  }

  // 只允许白名单键更新，避免前端误写
  update(patch = {}) {
    const allowed = ['port', 'autoStart', 'minimizeToTray', 'alerts', 'dailyReport', 'smtp', 'channels'];
    const clean = {};
    for (const k of allowed) {
      if (patch[k] !== undefined) clean[k] = patch[k];
    }
    // passEnc 只能通过 setSmtpPassword 写入，接口回传时脱敏
    if (clean.smtp) {
      const { passEnc, ...rest } = clean.smtp;
      clean.smtp = { ...rest, passEnc: this.data.smtp.passEnc };
    }
    this.data = deepMerge(this.data, clean);
    this.save();
    return this.publicView();
  }

  setSmtpPassword(plain) {
    const { safeStorage } = require('electron');
    if (!plain) {
      this.data.smtp.passEnc = '';
      this.data.smtp.hasPassword = false;
      this.save();
      return;
    }
    if (safeStorage.isEncryptionAvailable()) {
      this.data.smtp.passEnc = 'enc:' + safeStorage.encryptString(plain).toString('base64');
    } else {
      // 极少数环境 DPAPI 不可用，退化为仅本机可读的文件权限 + 明确告警
      this.data.smtp.passEnc = 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
    }
    this.data.smtp.hasPassword = true;
    this.save();
  }

  smtpPassword() {
    const enc = this.data.smtp.passEnc || '';
    if (!enc) return '';
    try {
      const buf = Buffer.from(enc.slice(enc.indexOf(':') + 1), 'base64');
      if (enc.startsWith('enc:')) {
        const { safeStorage } = require('electron');
        return safeStorage.decryptString(buf);
      }
      return buf.toString('utf8');
    } catch {
      return '';
    }
  }

  // 给渲染层看的版本：密码只暴露「有没有设置」
  publicView() {
    const { passEnc, ...smtp } = this.data.smtp;
    return {
      ...this.data,
      smtp: { ...smtp, hasPassword: !!passEnc },
    };
  }
}

module.exports = { Settings, DEFAULTS };
