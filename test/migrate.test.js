'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateData } = require('../src/migrate');

function tmp(name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), name));
  return d;
}

test('迁移会把 settings 与 runtime 复制到新目录', () => {
  const old = tmp('wb-old-');
  const next = tmp('wb-new-');
  fs.writeFileSync(path.join(old, 'settings.json'), '{"port":7863}');
  fs.mkdirSync(path.join(old, 'runtime', 'auths'), { recursive: true });
  fs.writeFileSync(path.join(old, 'runtime', 'config.json'), '{"api_key":"k"}');
  fs.writeFileSync(path.join(old, 'runtime', 'auths', 'u1.json'), '{}');

  const r = migrateData(old, next);
  assert.strictEqual(r.settings, true);
  assert.strictEqual(r.runtime, true);
  assert.deepStrictEqual(r.skipped, []);
  assert.ok(fs.existsSync(path.join(next, 'settings.json')));
  assert.ok(fs.existsSync(path.join(next, 'runtime', 'auths', 'u1.json')));
  // 保留旧目录，迁移失败可回退
  assert.ok(fs.existsSync(path.join(old, 'runtime', 'auths', 'u1.json')));
});

test('目标已有数据时不覆盖', () => {
  const old = tmp('wb-old-');
  const next = tmp('wb-new-');
  fs.writeFileSync(path.join(old, 'settings.json'), '{"port":1}');
  fs.mkdirSync(path.join(old, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(old, 'runtime', 'config.json'), 'old');
  fs.writeFileSync(path.join(next, 'settings.json'), '{"port":2}');
  fs.mkdirSync(path.join(next, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(next, 'runtime', 'config.json'), 'new');

  const r = migrateData(old, next);
  assert.strictEqual(r.settings, false);
  assert.strictEqual(r.runtime, false);
  assert.deepStrictEqual(r.skipped.sort(), ['runtime', 'settings.json']);
  assert.strictEqual(fs.readFileSync(path.join(next, 'settings.json'), 'utf8'), '{"port":2}');
  assert.strictEqual(fs.readFileSync(path.join(next, 'runtime', 'config.json'), 'utf8'), 'new');
});

test('同目录不产生任何复制', () => {
  const d = tmp('wb-same-');
  const r = migrateData(d, d);
  assert.deepStrictEqual(r, { settings: false, runtime: false, skipped: [] });
});
