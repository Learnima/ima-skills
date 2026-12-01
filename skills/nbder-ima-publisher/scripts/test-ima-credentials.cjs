#!/usr/bin/env node
/**
 * 单元测试：lib/ima-credentials.cjs 的凭证可解析性判断
 *
 * 运行：node scripts/test-ima-credentials.cjs
 * 前置条件：无网络、无真实凭证（用临时目录与假 ima_api.cjs）
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { hasResolvableCredentials } = require('../lib/ima-credentials.cjs');

let pass = 0;
let total = 0;
const failures = [];

function test(name, fn) {
  total += 1;
  try {
    fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
  }
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeScript(dir, body) {
  const file = path.join(dir, 'ima_api.cjs');
  fs.writeFileSync(file, body);
  return file;
}

const cleanEnv = {};

console.log('\n== ima-credentials ==');

test('显式凭证优先', () => {
  const r = hasResolvableCredentials({ clientId: 'c', apiKey: 'k', scriptPath: '', env: cleanEnv, home: '/nope' });
  assert.deepStrictEqual(r, { ok: true, source: 'publisher.openapi 显式凭证' });
});

test('环境变量次之（两种命名都认）', () => {
  assert.strictEqual(hasResolvableCredentials({ env: { IMA_OPENAPI_CLIENTID: 'c', IMA_OPENAPI_APIKEY: 'k' }, home: '/nope' }).ok, true);
  assert.strictEqual(hasResolvableCredentials({ env: { IMA_CLIENT_ID: 'c', IMA_API_KEY: 'k' }, home: '/nope' }).source.startsWith('环境变量'), true);
});

test('ima_api.cjs 导出 loadCredentials 且能解析 → ok，并带回来源描述', () => {
  const dir = tmpDir('ima-cred-');
  const script = writeScript(dir, 'exports.loadCredentials = () => ({ clientId: "c", apiKey: "k", source: { description: "config 文件 [default] 段（ini 格式）" } });');
  const r = hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home: '/nope' });
  assert.deepStrictEqual(r, { ok: true, source: 'config 文件 [default] 段（ini 格式）' });
});

test('loadCredentials 抛错（未找到凭证）→ ok=false 且 reason 透传', () => {
  const dir = tmpDir('ima-cred-');
  const script = writeScript(dir, 'exports.loadCredentials = () => { const e = new Error("missing credentials"); e.msg = "未找到 IMA 凭证"; throw e; };');
  const r = hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home: '/nope' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, '未找到 IMA 凭证');
});

test('ima_api.cjs 加载失败 → ok=false 并说明', () => {
  const dir = tmpDir('ima-cred-');
  const script = writeScript(dir, 'this is not valid javascript {{{');
  const r = hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home: '/nope' });
  assert.strictEqual(r.ok, false);
  assert.ok(/无法加载/.test(r.reason));
});

test('旧版脚本未导出 loadCredentials：有 ~/.config/ima/config → ok；只有旧式文件 → ok；什么都没有 → false', () => {
  const dir = tmpDir('ima-cred-');
  const script = writeScript(dir, 'exports.imaApi = async () => "";');
  const home = tmpDir('ima-home-');
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  assert.strictEqual(hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home }).ok, false);
  fs.mkdirSync(path.join(home, '.config', 'ima'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'ima', 'config'), '[default]\nclient_id = c\napi_key = k\n');
  const withConfig = hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home });
  assert.strictEqual(withConfig.ok, true);
  assert.ok(/旧版 ima_api.cjs/.test(withConfig.source));
  fs.unlinkSync(path.join(home, '.config', 'ima', 'config'));
  fs.writeFileSync(path.join(home, '.config', 'ima', 'client_id'), 'c');
  fs.writeFileSync(path.join(home, '.config', 'ima', 'api_key'), 'k');
  assert.ok(hasResolvableCredentials({ scriptPath: script, env: cleanEnv, home }).source.includes('旧式文件'));
});

test('scriptPath 缺失 / 文件不存在 → false 且原因不同', () => {
  assert.ok(/未指定 ima_api.cjs/.test(hasResolvableCredentials({ scriptPath: '', env: cleanEnv, home: '/nope' }).reason));
  assert.ok(/不存在/.test(hasResolvableCredentials({ scriptPath: '/nope/ima_api.cjs', env: cleanEnv, home: '/nope' }).reason));
});

test('仓库内 nbder-ima-skill 1.1.10 导出了 loadCredentials', () => {
  const mod = require(path.join(__dirname, '..', '..', 'nbder-ima-skill', 'ima_api.cjs'));
  assert.strictEqual(typeof mod.loadCredentials, 'function');
});

console.log(`\n${pass}/${total} 通过`);
if (failures.length) {
  console.log('失败用例：');
  for (const f of failures) console.log(`  - ${f.name}: ${f.err.message}`);
  process.exitCode = 1;
}
