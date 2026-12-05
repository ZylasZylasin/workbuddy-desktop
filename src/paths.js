'use strict';
// paths.js 统一解析运行时目录与网关程序位置。
//
// 关键设计：设置文件本身放在 dataDir() 里，而 dataDir 又允许用户自定义 —— 这是循环依赖。
// 解决办法是在「不可变的默认位置」保留一个极小的引导文件 location.json，只记两个路径：
//   { dataDir: "D:\\WorkBuddy Data", sidecarPath: "D:\\tools\\wb2api.exe" }
// 这样无论数据目录搬到哪里，程序都能先找到引导文件，再找到真正的配置和账号。
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

const DEFAULT_DIR = app.getPath('userData');
const LOCATION_FILE = path.join(DEFAULT_DIR, 'location.json');

function ensure(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readLocations() {
  try {
    const o = JSON.parse(fs.readFileSync(LOCATION_FILE, 'utf8'));
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

// 只写已知键；不覆盖未涉及的字段
function writeLocation(key, value) {
  ensure(DEFAULT_DIR);
  const cur = readLocations();
  if (value) cur[key] = value;
  else delete cur[key];
  fs.writeFileSync(LOCATION_FILE, JSON.stringify(cur, null, 2), 'utf8');
  return cur;
}

function defaultDataDir() {
  ensure(DEFAULT_DIR);
  return DEFAULT_DIR;
}

function dataDir() {
  const custom = readLocations().dataDir;
  const dir = typeof custom === 'string' && custom.trim() ? custom : DEFAULT_DIR;
  ensure(dir);
  return dir;
}

function runtimeDir() {
  // sidecar 的工作目录：config.json / auths / data / logs 都在这里
  const dir = path.join(dataDir(), 'runtime');
  ensure(dir);
  ensure(path.join(dir, 'auths'));
  ensure(path.join(dir, 'data'));
  ensure(path.join(dir, 'logs'));
  return dir;
}

// 网关程序位置：用户自定义 > 打包内置 > 开发态项目 runtime
function sidecarPath() {
  const custom = readLocations().sidecarPath;
  const candidates = [];
  if (typeof custom === 'string' && custom.trim()) candidates.push(custom);
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'wb2api.exe'));
  candidates.push(path.join(__dirname, '..', 'runtime', 'wb2api.exe'));
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

module.exports = {
  dataDir,
  runtimeDir,
  sidecarPath,
  defaultDataDir,
  readLocations,
  writeLocation,
  ensure,
  LOCATION_FILE,
  DEFAULT_DIR,
};
