#!/usr/bin/env node
/**
 * nbder-ima-skill 多凭证配置测试脚本
 *
 * 验证 profile 命名规范和凭证加载优先级。
 * 一键运行：node test-profiles.cjs
 *
 * 前置条件：
 *   - 无需真实凭证（用假凭证测试加载逻辑）
 *   - 会临时创建/删除 ~/.config/ima/config 文件
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SKILL_DIR = path.join(__dirname, 'skills', 'nbder-ima-skill');
const API_SCRIPT = path.join(SKILL_DIR, 'ima_api.cjs');
const CONFIG_DIR = path.join(os.homedir(), '.config', 'ima');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config');
const LEGACY_CLIENT_ID = path.join(CONFIG_DIR, 'client_id');
const LEGACY_API_KEY = path.join(CONFIG_DIR, 'api_key');

let testCount = 0;
let passCount = 0;
const failures = [];

function test(name, fn) {
  testCount++;
  try {
    fn();
    passCount++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
  }
}

/**
 * 调用 ima_api.cjs 并返回 stderr 中的 debug 输出
 */
function runDebug(args = [], env = {}) {
  const fullEnv = { ...process.env, ...env };
  const result = spawnSync('node', [API_SCRIPT, 'openapi/check_skill_update', '{}', ...args, '--debug'], {
    encoding: 'utf8',
    timeout: 10000,
    env: fullEnv,
  });
  return {
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    exitCode: result.status,
  };
}

/**
 * 从 debug 输出中提取字段
 */
function extractField(stderr, field) {
  const lines = stderr.split(/\r?\n/);
  for (const line of lines) {
    const pattern = new RegExp(`^${field}:\\s*(.+)$`);
    const m = line.match(pattern);
    if (m) return m[1].trim();
  }
  return null;
}

/**
 * 备份现有凭证文件
 */
function backup() {
  const backups = {};
  for (const f of [CONFIG_FILE, LEGACY_CLIENT_ID, LEGACY_API_KEY]) {
    if (fs.existsSync(f)) {
      backups[f] = fs.readFileSync(f);
      fs.unlinkSync(f);
    }
  }
  return backups;
}

/**
 * 恢复凭证文件
 */
function restore(backups) {
  for (const [f, data] of Object.entries(backups)) {
    fs.writeFileSync(f, data);
  }
  // 清理测试创建的文件
  for (const f of [CONFIG_FILE, LEGACY_CLIENT_ID, LEGACY_API_KEY]) {
    if (!backups[f] && fs.existsSync(f)) {
      fs.unlinkSync(f);
    }
  }
}

/**
 * 写入 config 文件
 */
function writeConfig(content) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, content, 'utf8');
}

/**
 * 写入旧式凭证文件
 */
function writeLegacyFiles(clientId, apiKey) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(LEGACY_CLIENT_ID, clientId, 'utf8');
  fs.writeFileSync(LEGACY_API_KEY, apiKey, 'utf8');
}

// ==================== 测试开始 ====================

console.log('\n========== nbder-ima-skill 多凭证配置测试 ==========\n');

const backups = backup();

try {
  // ---------- 组 1: config 文件 INI 格式 ----------

  console.log('【组 1】INI 格式 config 文件');

  test('账号名 profile（zhangsan）能正确加载', () => {
    writeConfig(`[default]
client_id = default_cid
api_key = default_akey

[zhangsan]
client_id = zs_cid
api_key = zs_akey

[company]
client_id = co_cid
api_key = co_akey
`);
    const result = runDebug(['{}'], { IMA_PROFILE: 'zhangsan' });
    const profile = extractField(result.stderr, 'Profile');
    const source = extractField(result.stderr, '来源');
    assert(profile === 'zhangsan', `Profile 应为 zhangsan，实际: ${profile}`);
    assert(source && source.includes('zhangsan'), `来源应包含 zhangsan，实际: ${source}`);
  });

  test('账号名 profile（company）能正确加载', () => {
    const result = runDebug(['{}'], { IMA_PROFILE: 'company' });
    const profile = extractField(result.stderr, 'Profile');
    assert(profile === 'company', `Profile 应为 company，实际: ${profile}`);
  });

  test('不指定 profile 时使用 [default]', () => {
    const result = runDebug(['{}'], {});
    const profile = extractField(result.stderr, 'Profile');
    const source = extractField(result.stderr, '来源');
    assert(profile === 'default', `Profile 应为 default，实际: ${profile}`);
    assert(source && source.includes('[default]'), `来源应包含 [default]，实际: ${source}`);
  });

  test('通过 options JSON 指定 profile', () => {
    const result = runDebug(['{"profile":"zhangsan"}'], {});
    const profile = extractField(result.stderr, 'Profile');
    assert(profile === 'zhangsan', `Profile 应为 zhangsan，实际: ${profile}`);
  });

  test('options profile 优先于 IMA_PROFILE 环境变量', () => {
    const result = runDebug(['{"profile":"company"}'], { IMA_PROFILE: 'zhangsan' });
    const profile = extractField(result.stderr, 'Profile');
    assert(profile === 'company', `options 应优先于环境变量，Profile 应为 company，实际: ${profile}`);
  });

  test('不存在的 profile 会报错', () => {
    const result = runDebug(['{}'], { IMA_PROFILE: 'nonexistent' });
    assert(result.stderr.includes('未找到 profile'), `应报错未找到 profile，实际 stderr: ${result.stderr.substring(0, 200)}`);
  });

  // ---------- 组 2: 优先级测试 ----------

  console.log('\n【组 2】凭证优先级');

  test('环境变量优先于 config 文件', () => {
    writeConfig(`[default]
client_id = config_cid
api_key = config_akey
`);
    const result = runDebug(['{}'], {
      IMA_OPENAPI_CLIENTID: 'env_cid',
      IMA_OPENAPI_APIKEY: 'env_akey',
    });
    const source = extractField(result.stderr, '来源');
    assert(source && source.includes('环境变量'), `应使用环境变量，来源: ${source}`);
  });

  test('config 文件 default 段优先于旧式文件', () => {
    writeConfig(`[default]
client_id = config_cid
api_key = config_akey
`);
    writeLegacyFiles('legacy_cid', 'legacy_akey');
    const result = runDebug(['{}'], {});
    const source = extractField(result.stderr, '来源');
    assert(source && source.includes('config 文件'), `应使用 config 文件，来源: ${source}`);
  });

  test('无 config 文件时回退到旧式文件', () => {
    if (fs.existsSync(CONFIG_FILE)) fs.unlinkSync(CONFIG_FILE);
    writeLegacyFiles('legacy_cid', 'legacy_akey');
    const result = runDebug(['{}'], {});
    const source = extractField(result.stderr, '来源');
    const level = extractField(result.stderr, '优先级');
    assert(source && source.includes('旧式文件'), `应使用旧式文件，来源: ${source}`);
    assert(level && level.includes('5'), `应为第 5 级，优先级: ${level}`);
  });

  test('无任何凭证时报错（code: -100）', () => {
    if (fs.existsSync(CONFIG_FILE)) fs.unlinkSync(CONFIG_FILE);
    if (fs.existsSync(LEGACY_CLIENT_ID)) fs.unlinkSync(LEGACY_CLIENT_ID);
    if (fs.existsSync(LEGACY_API_KEY)) fs.unlinkSync(LEGACY_API_KEY);
    const result = runDebug(['{}'], {});
    assert(result.stderr.includes('未找到 IMA 凭证'), `应报错未找到凭证，实际: ${result.stderr.substring(0, 200)}`);
  });

  // ---------- 组 3: JSON 格式 config ----------

  console.log('\n【组 3】JSON 格式 config 文件');

  test('JSON 格式 config 能正确解析', () => {
    writeConfig(JSON.stringify({
      default: { client_id: 'def_cid', api_key: 'def_akey' },
      zhangsan: { client_id: 'zs_cid', api_key: 'zs_akey' },
      company: { client_id: 'co_cid', api_key: 'co_akey' },
    }, null, 2));
    const result = runDebug(['{"profile":"zhangsan"}'], {});
    const profile = extractField(result.stderr, 'Profile');
    const source = extractField(result.stderr, '来源');
    assert(profile === 'zhangsan', `Profile 应为 zhangsan，实际: ${profile}`);
    assert(source && source.includes('json'), `来源应包含 json 格式，实际: ${source}`);
  });

  test('JSON 格式 default 段也能加载', () => {
    const result = runDebug(['{}'], {});
    const profile = extractField(result.stderr, 'Profile');
    assert(profile === 'default', `Profile 应为 default，实际: ${profile}`);
  });

  // ---------- 组 4: --debug 输出格式 ----------

  console.log('\n【组 4】--debug 输出格式');

  test('debug 输出包含完整优先级参考', () => {
    writeConfig(`[default]\nclient_id = cid\napi_key = akey\n`);
    const result = runDebug(['{}'], {});
    assert(result.stderr.includes('优先级参考'), `应包含优先级参考，实际: ${result.stderr.substring(0, 300)}`);
    assert(result.stderr.includes('1.'), '应包含第 1 级说明');
    assert(result.stderr.includes('5.'), '应包含第 5 级说明');
  });

  test('debug 输出包含 Profile 字段（使用 config 时）', () => {
    const result = runDebug(['{}'], {});
    const profile = extractField(result.stderr, 'Profile');
    assert(profile, '应包含 Profile 字段');
  });

  test('debug 输出不包含 Profile 字段（使用环境变量时）', () => {
    const result = runDebug(['{}'], {
      IMA_OPENAPI_CLIENTID: 'env_cid',
      IMA_OPENAPI_APIKEY: 'env_akey',
    });
    const profile = extractField(result.stderr, 'Profile');
    assert(!profile, `环境变量方式不应有 Profile，实际: ${profile}`);
  });

} finally {
  restore(backups);
}

// ==================== 测试结果 ====================

console.log('\n========== 测试结果 ==========');
console.log(`  通过: ${passCount}/${testCount}`);
console.log(`  失败: ${testCount - passCount}/${testCount}`);
if (failures.length > 0) {
  console.log('\n失败用例:');
  failures.forEach((f, i) => {
    console.log(`  ${i + 1}. ${f.name}`);
    console.log(`     ${f.err.message}`);
  });
  process.exit(1);
} else {
  console.log('\n✅ 所有测试通过！');
  process.exit(0);
}

// ==================== 工具函数 ====================

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
