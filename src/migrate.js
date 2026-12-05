'use strict';
// migrate.js 把旧数据目录里的配置和账号搬到新目录。
// 目标已有同名内容时不覆盖 —— 用户可能已经在新位置放过数据，覆盖等于毁号。
const fs = require('fs');
const path = require('path');

function migrateData(oldData, newData) {
  const result = { settings: false, runtime: false, skipped: [] };
  if (!oldData || !newData || path.resolve(oldData) === path.resolve(newData)) return result;

  fs.mkdirSync(newData, { recursive: true });
  // 先探可写性：Program Files 这类只读目录要在复制前挡掉
  const probe = path.join(newData, '.wb-write-test');
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);

  const srcSettings = path.join(oldData, 'settings.json');
  const dstSettings = path.join(newData, 'settings.json');
  if (fs.existsSync(srcSettings) && !fs.existsSync(dstSettings)) {
    fs.copyFileSync(srcSettings, dstSettings);
    result.settings = true;
  } else if (fs.existsSync(dstSettings)) {
    result.skipped.push('settings.json');
  }

  const srcRuntime = path.join(oldData, 'runtime');
  const dstRuntime = path.join(newData, 'runtime');
  if (fs.existsSync(srcRuntime) && !fs.existsSync(dstRuntime)) {
    fs.cpSync(srcRuntime, dstRuntime, { recursive: true });
    result.runtime = true;
  } else if (fs.existsSync(dstRuntime)) {
    result.skipped.push('runtime');
  }

  return result;
}

module.exports = { migrateData };
