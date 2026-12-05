'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wbapi', {
  info: () => ipcRenderer.invoke('app:info'),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  setSmtpPassword: (plain) => ipcRenderer.invoke('settings:setSmtpPassword', plain),

  pickDir: () => ipcRenderer.invoke('paths:pickDir'),
  pickExe: () => ipcRenderer.invoke('paths:pickExe'),
  setPaths: (patch) => ipcRenderer.invoke('paths:set', patch),

  startSidecar: () => ipcRenderer.invoke('sidecar:start'),
  stopSidecar: () => ipcRenderer.invoke('sidecar:stop'),
  restartSidecar: () => ipcRenderer.invoke('sidecar:restart'),
  sidecarState: () => ipcRenderer.invoke('sidecar:query'),

  refresh: () => ipcRenderer.invoke('watcher:refresh'),
  timeline: () => ipcRenderer.invoke('watcher:timeline'),
  stats: () => ipcRenderer.invoke('watcher:stats'),

  openPanel: () => ipcRenderer.invoke('panel:open'),
  startLogin: (realm) => ipcRenderer.invoke('login:start', realm),

  testMail: () => ipcRenderer.invoke('mail:test'),
  verifyMail: () => ipcRenderer.invoke('mail:verify'),
  sendReport: () => ipcRenderer.invoke('mail:report'),

  accountAction: (uid, action) => ipcRenderer.invoke('account:action', { uid, action }),
  checkinAll: () => ipcRenderer.invoke('bulk:checkin'),
  balanceAll: () => ipcRenderer.invoke('bulk:balance'),

  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  openExternal: (u) => ipcRenderer.invoke('shell:openExternal', u),
  hide: () => ipcRenderer.invoke('tray:hide'),

  onStatus: (cb) => ipcRenderer.on('watcher:status', (_e, d) => cb(d)),
  onSidecar: (cb) => ipcRenderer.on('sidecar:state', (_e, d) => cb(d)),
  onSidecarLog: (cb) => ipcRenderer.on('sidecar:log', (_e, d) => cb(d)),
  onEvents: (cb) => ipcRenderer.on('alerts:events', (_e, d) => cb(d)),
  onTimeline: (cb) => ipcRenderer.on('alerts:timeline', (_e, d) => cb(d)),
  onMail: (cb) => ipcRenderer.on('alerts:mail', (_e, d) => cb(d)),
  onLogin: (cb) => ipcRenderer.on('login:result', (_e, d) => cb(d)),
});
