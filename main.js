'use strict';
// main.js 主进程：单实例、窗口、sidecar、watcher、托盘、IPC。
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, Notification, Tray, Menu, nativeImage, shell, dialog } = require('electron');

const { Sidecar } = require('./src/sidecar');
const { WbClient } = require('./src/wb-client');
const { Settings } = require('./src/settings');
const { Watcher } = require('./src/watch/watcher');
const { Dispatcher } = require('./src/alerts/dispatcher');
const { Mailer } = require('./src/alerts/mailer');
const { migrateData } = require('./src/migrate');
const { runtimeDir, sidecarPath, dataDir, defaultDataDir, readLocations, writeLocation } = require('./src/paths');

// Windows 通知必须设置 AppUserModelID，否则 toast 不显示
app.setAppUserModelId('com.workbuddy.desktop');

// 状态变量先于 bootstrap() 声明，避免在模块求值阶段踩到 TDZ
let mainWindow = null;
let loginWindow = null;
let tray = null;
let quitting = false;
let settings = null;
let client = null;
let sidecar = null;
let watcher = null;
let dispatcher = null;
let mailer = null;
let dailyTimer = null;
let lastStatus = null; // 最近一次状态快照，用于窗口重载/首次加载时补发

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  bootstrap();
}

function bootstrap() {
  app.on('second-instance', () => showMain());

  app.whenReady().then(async () => {
    settings = new Settings();
    client = new WbClient({ port: settings.get('port') });
    mailer = new Mailer(settings);
    dispatcher = new Dispatcher({ settings, mailer, notify: showNotification });

    sidecar = new Sidecar({ port: settings.get('port') });
    sidecar.on('state', (s) => {
      if (s.state === 'ready') client.setApiKey(sidecar.readApiKey());
      send('sidecar:state', s);
    });
    sidecar.on('log', (l) => send('sidecar:log', l));

    watcher = new Watcher({
      client,
      settings,
      dispatcher,
      intervalMs: settings.get('alerts').pollSeconds * 1000,
    });
    watcher.on('status', (payload) => {
      lastStatus = sanitizeStatus(payload);
      send('watcher:status', lastStatus);
      updateTray(payload);
    });
    dispatcher.on('events', (events) => send('alerts:events', events));
    dispatcher.on('timeline', (list) => send('alerts:timeline', list));
    dispatcher.on('mail-sent', (info) => send('alerts:mail', { ok: true, ...info }));
    dispatcher.on('mail-error', (info) => send('alerts:mail', { ok: false, ...info }));

    createWindow();
    createTray();

    if (settings.get('autoStart')) {
      await sidecar.start();
      client.setApiKey(sidecar.readApiKey());
      watcher.start();
    }
    scheduleDailyReport();
  });

  app.on('window-all-closed', () => {
    // 最小化到托盘模式下一律不退出；否则关窗即退出
    if (!settings || !settings.get('minimizeToTray')) app.quit();
  });

  app.on('before-quit', async (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    watcher && watcher.stop();
    clearInterval(dailyTimer);
    if (sidecar) await sidecar.stop();
    app.exit(0);
  });
}

function showMain() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 940,
    minHeight: 620,
    backgroundColor: '#0f1115',
    title: 'WorkBuddy Desktop',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true, // 上游面板用 <webview> 嵌入（CSP frame-ancestors 只约束 iframe）
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // 渲染层就绪前主进程已经推过状态，这里补发一次，避免首屏停留在「未启动」
  mainWindow.webContents.on('did-finish-load', () => {
    send('sidecar:state', { state: sidecar ? sidecar.state : 'stopped' });
    if (lastStatus) send('watcher:status', lastStatus);
  });

  mainWindow.on('close', (e) => {
    if (!quitting && settings && settings.get('minimizeToTray')) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'tray.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) img = nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('WorkBuddy Desktop');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开控制台', click: () => showMain() },
      { label: '打开上游面板', click: () => openPanelWindow() },
      { type: 'separator' },
      { label: '重启网关', click: async () => { await sidecar.stop(); await sidecar.start(); } },
      { label: '立即刷新状态', click: () => watcher && watcher.tick() },
      { type: 'separator' },
      { label: '退出', click: () => { quitting = true; app.quit(); } },
    ]),
  );
  tray.on('double-click', () => showMain());
}

function updateTray(payload) {
  if (!tray) return;
  if (!payload.ok) {
    tray.setToolTip('WorkBuddy Desktop · 网关无响应');
    return;
  }
  const s = payload.status || {};
  tray.setToolTip(`WorkBuddy Desktop · 可用 ${s.healthy}/${s.total}`);
}

function showNotification(e) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: e.title,
    body: e.detail,
    urgency: e.severity === 'critical' ? 'critical' : 'normal',
    silent: false,
  });
  n.on('click', () => showMain());
  n.show();
}

// 主窗口要轮询状态，但不需要把 token 之类的东西带过去；
// /status 本身已脱敏，这里再裁掉不必要的字段。
function sanitizeStatus(payload) {
  if (!payload.ok) return { ok: false, error: payload.error, failStreak: payload.failStreak };
  const s = payload.status || {};
  return {
    ok: true,
    healthy: s.healthy,
    total: s.total,
    accounts: (s.accounts || []).map((a) => ({
      uid: a.uid,
      nickname: a.nickname,
      credits: a.credits,
      credits_total: a.credits_total,
      disabled: a.disabled,
      disabled_reason: a.disabled_reason,
      paused: a.paused,
      cooling: a.cooling,
      cool_kind: a.cool_kind,
      cool_remaining_sec: a.cool_remaining_sec,
      soft_streak: a.soft_streak,
      realm: a.realm,
      enterprise: a.enterprise,
      rate_limited_models: (a.rate_limited_models || []).map((m) => ({ model: m.model || m.name })),
      last_success: a.last_success,
    })),
  };
}

function send(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

// ── 内嵌上游面板 ────────────────────────────────────────────
// 用独立 BrowserWindow 承载，等效「程序内的浏览器」；
// 不拦截 cookie、不改 UA 以外的任何东西。
function openPanelWindow() {
  const port = settings.get('port');
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'WorkBuddy 面板',
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.loadURL(`http://127.0.0.1:${port}/panel/`);
  return win;
}

// ── 内嵌 OAuth 登录 ────────────────────────────────────────
// 流程：login/start 拿官方授权页 → 程序内新窗口打开 → 轮询 login/poll
// → 上游自己落盘凭证并热加载 → 关窗、刷新主界面。
async function startLogin(realm = 'cn') {
  const started = await client.loginStart(realm);
  if (!started || !started.url) throw new Error('授权地址获取失败');

  if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
  loginWindow = new BrowserWindow({
    width: 520,
    height: 760,
    parent: mainWindow,
    modal: false,
    title: '登录 WorkBuddy 账号',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  // 授权页可能按 UA 判断客户端；去掉 Electron 标识，保持标准 Chrome UA
  loginWindow.webContents.setUserAgent(
    loginWindow.webContents.getUserAgent().replace(/\sElectron\/[\d.]+/, '').replace(/\sworkbuddy-desktop\/[\d.]+/, ''),
  );
  loginWindow.loadURL(started.url);

  const state = started.state;
  const deadline = Date.now() + 10 * 60_000;
  const poll = async () => {
    if (Date.now() > deadline) {
      send('login:result', { ok: false, error: '登录超时（10 分钟），请重新发起' });
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
      return;
    }
    try {
      const r = await client.loginPoll(state);
      if (r && r.done) {
        if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
        client.setApiKey(sidecar.readApiKey());
        await watcher.tick();
        send('login:result', { ok: true, uid: r.uid, nickname: r.nickname });
        return;
      }
    } catch (err) {
      // 未完成时上游返回 done=false；真正的错误（state 失效等）到这里才停
      if (/404|unknown or expired/.test(err.message)) {
        send('login:result', { ok: false, error: '登录会话已过期，请重试' });
        if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
        return;
      }
    }
    setTimeout(poll, 3000);
  };
  setTimeout(poll, 2500);

  return { ok: true, started: true };
}

// ── 日报 ──────────────────────────────────────────────────
function scheduleDailyReport() {
  clearInterval(dailyTimer);
  const { hour, minute } = settings.get('dailyReport');
  let lastFired = '';
  dailyTimer = setInterval(async () => {
    const now = new Date();
    const stamp = `${now.toDateString()} ${hour}:${minute}`;
    if (now.getHours() !== Number(hour) || now.getMinutes() !== Number(minute)) return;
    if (lastFired === stamp) return;
    lastFired = stamp;
    await sendDailyReport();
  }, 30_000);
}

async function buildReport() {
  const status = watcher.lastStatus || (await client.status());
  const accounts = (status.accounts || []).map((a) => ({
    uid: a.uid,
    nickname: a.nickname,
    credits: a.credits,
    disabled: a.disabled,
    cooling: a.cooling,
    paused: a.paused,
    realm: a.realm || 'cn',
  }));
  return {
    accounts,
    healthy: status.healthy,
    total: status.total,
    daysUsage: null,
    events: dispatcher.counters.total,
  };
}

async function sendDailyReport() {
  try {
    const payload = await buildReport();
    await dispatcher.dispatchDailyReport(payload);
    send('alerts:mail', { ok: true, kind: 'daily', at: Date.now() });
  } catch (err) {
    send('alerts:mail', { ok: false, error: err.message, kind: 'daily' });
  }
}

// ── IPC ───────────────────────────────────────────────────
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  runtimeDir: runtimeDir(),
  dataDir: dataDir(),
  sidecar: sidecarPath(),
  platform: process.platform,
}));

// ── 路径自定义 ───────────────────────────────────────────
// 数据目录里存着 settings.json 和账号凭证，换位置必须连数据一起搬。
// location.json 永远留在默认位置当引导，所以搬完仍能找到配置。
ipcMain.handle('paths:pickDir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择数据目录',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: dataDir(),
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('paths:pickExe', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择网关程序 wb2api.exe',
    properties: ['openFile'],
    defaultPath: sidecarPath() || undefined,
    filters: [
      { name: '可执行文件', extensions: ['exe'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('paths:set', async (_e, patch = {}) => {
  const out = { ok: false, error: '', changed: false };
  try {
    const oldData = dataDir();
    const wantData = typeof patch.dataDir === 'string' && patch.dataDir.trim()
      ? path.resolve(patch.dataDir.trim()) : '';
    const wantExeRaw = typeof patch.sidecarPath === 'string' && patch.sidecarPath.trim()
      ? path.resolve(patch.sidecarPath.trim()) : '';
    // 表单回填的是「当前解析出的路径」，若它其实就是内置 exe，视为未自定义，
    // 免得升级换安装目录后引导文件还指向旧版本的位置。
    const builtin = process.resourcesPath ? path.resolve(path.join(process.resourcesPath, 'wb2api.exe')) : '';
    const wantExe = wantExeRaw && wantExeRaw === builtin ? '' : wantExeRaw;

    if (wantData && wantData !== oldData) {
      const moved = migrateData(oldData, wantData);
      out.migrated = moved;
      writeLocation('dataDir', wantData);
      out.changed = true;
    }

    if (patch.sidecarPath !== undefined) {
      if (wantExe && !fs.existsSync(wantExe)) throw new Error(`网关程序不存在：${wantExe}`);
      const current = readLocations().sidecarPath || '';
      if (wantExe !== current) {
        writeLocation('sidecarPath', wantExe || null);
        out.changed = true;
      }
    }
    out.ok = true;
  } catch (err) {
    out.error = err.message;
    return out;
  }

  if (out.changed) {
    // watcher / sidecar 的工作目录和日志路径都在构造时解析过，换路径必须重启
    watcher && watcher.stop();
    clearInterval(dailyTimer);
    if (sidecar) await sidecar.stop();
    quitting = true;
    setTimeout(() => { app.relaunch(); app.exit(0); }, 700);
  }
  return out;
});

ipcMain.handle('settings:get', () => settings.publicView());
ipcMain.handle('settings:save', (_e, patch) => {
  const view = settings.update(patch);
  if (patch.port !== undefined && Number(patch.port) !== client.port) {
    // 端口变更需要重启网关才生效，这里先落盘，提示用户重启
    return { ...view, needRestart: true };
  }
  if (patch.alerts && patch.alerts.pollSeconds) {
    watcher.setInterval_(Number(patch.alerts.pollSeconds) * 1000);
  }
  return view;
});
ipcMain.handle('settings:setSmtpPassword', (_e, plain) => {
  settings.setSmtpPassword(plain);
  return settings.publicView();
});

ipcMain.handle('sidecar:query', () => ({ state: sidecar ? sidecar.state : 'stopped', port: sidecar ? sidecar.port : 0 }));
ipcMain.handle('sidecar:start', async () => { await sidecar.start(); return sidecar.state; });
ipcMain.handle('sidecar:stop', async () => { await sidecar.stop(); return sidecar.state; });
ipcMain.handle('sidecar:restart', async () => {
  await sidecar.stop();
  sidecar.stopping = false;
  await sidecar.start();
  return sidecar.state;
});

ipcMain.handle('watcher:refresh', async () => {
  await watcher.tick();
  return sanitizeStatus({ ok: true, status: watcher.lastStatus || {} });
});
ipcMain.handle('watcher:timeline', () => dispatcher.timeline);
ipcMain.handle('watcher:stats', () => dispatcher.counters);

ipcMain.handle('panel:open', () => { openPanelWindow(); return true; });
ipcMain.handle('login:start', async (_e, realm) => {
  try {
    return await startLogin(realm || 'cn');
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('mail:test', async () => {
  try {
    await mailer.sendTest();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('mail:verify', async () => {
  try {
    await mailer.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('mail:report', async () => {
  await sendDailyReport();
  return { ok: true };
});

ipcMain.handle('account:action', async (_e, { uid, action }) => {
  try {
    await client.accountAction(uid, action);
    await watcher.tick();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('bulk:checkin', async () => {
  try { return { ok: true, result: await client.checkinAll() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('bulk:balance', async () => {
  try { return { ok: true, result: await client.balanceAll() }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('shell:openPath', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:openExternal', (_e, url) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});

ipcMain.handle('tray:hide', () => { mainWindow && mainWindow.hide(); });
ipcMain.handle('dialog:error', (_e, msg) => dialog.showErrorBox('WorkBuddy Desktop', msg));
