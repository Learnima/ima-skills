#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_BASE_URL = 'https://ima.qq.com';
const DEFAULT_LAST_CHECK_FILE = path.join(os.homedir(), '.config/ima/last_update_check');

// Only two categories of errors:
//   -100: programmatic error (bad args, missing credentials, network, etc.)
//   -200: skill update available
const ERR_PROGRAMMATIC = -100;
const ERR_UPDATE_AVAILABLE = -200;

function readFileSafe(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

/**
 * 解析 ~/.config/ima/config 多凭证配置文件
 *
 * 文件格式（INI 风格，类似 git config）：
 *
 *   [default]
 *   client_id = your_default_client_id
 *   api_key = your_default_api_key
 *
 *   [zhangsan]
 *   client_id = zhangsan_client_id
 *   api_key = zhangsan_api_key
 *
 *   [company]
 *   client_id = company_client_id
 *   api_key = company_api_key
 *
 * 也可以用 JSON 格式：
 *
 *   {
 *     "default": { "client_id": "...", "api_key": "..." },
 *     "zhangsan": { "client_id": "...", "api_key": "..." },
 *     "company": { "client_id": "...", "api_key": "..." }
 *   }
 *
 * 优先级：options.profile 指定的 profile > [default] 段 > 顶层 client_id/api_key 文件
 */
function loadConfigProfiles() {
  const configPath = path.join(os.homedir(), '.config/ima/config');
  const raw = readFileSafe(configPath);
  if (!raw) return null;

  // 尝试 JSON 格式
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { profiles: parsed, format: 'json' };
    }
  } catch {
    // 非 JSON，按 INI 解析
  }

  // INI 格式解析
  const profiles = {};
  let currentSection = 'default';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // [section]
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      if (!profiles[currentSection]) profiles[currentSection] = {};
      continue;
    }

    // key = value
    const kvMatch = trimmed.match(/^(\w+)\s*=\s*(.+)$/);
    if (kvMatch) {
      const key = kvMatch[1].trim();
      const value = kvMatch[2].trim().replace(/^["']|["']$/g, '');
      if (!profiles[currentSection]) profiles[currentSection] = {};
      profiles[currentSection][key] = value;
    }
  }

  return Object.keys(profiles).length > 0 ? { profiles, format: 'ini' } : null;
}

function loadCredentials(options = {}) {
  const source = { level: 0, description: '', profile: '', configFormat: '' };

  // 1. 显式传入的凭证（最高优先级）
  if (options.clientId && options.apiKey) {
    source.level = 1;
    source.description = 'options.clientId + options.apiKey（程序内显式传入）';
    return { clientId: options.clientId, apiKey: options.apiKey, source };
  }

  // 2. 环境变量
  const envClientId =
    process.env.IMA_CLIENT_ID ||
    process.env.IMA_OPENAPI_CLIENTID;
  const envApiKey =
    process.env.IMA_API_KEY ||
    process.env.IMA_OPENAPI_APIKEY;
  if (envClientId && envApiKey) {
    source.level = 2;
    source.description = '环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY';
    return { clientId: envClientId, apiKey: envApiKey, source };
  }

  // 3. config 文件中的指定 profile
  const profileName = options.profile || process.env.IMA_PROFILE || process.env.IMA_OPENAPI_PROFILE;
  const configData = loadConfigProfiles();
  if (configData) {
    source.configFormat = configData.format;
    const targetProfile = profileName || 'default';
    const profile = configData.profiles[targetProfile];
    if (profile && profile.client_id && profile.api_key) {
      source.level = profileName ? 3 : 4;
      source.profile = targetProfile;
      source.description = profileName
        ? `config 文件 profile "${profileName}"（${configData.format} 格式）`
        : `config 文件 [default] 段（${configData.format} 格式）`;
      return { clientId: profile.client_id, apiKey: profile.api_key, source };
    }
    // 如果指定了 profile 但不存在，报错
    if (profileName && !profile) {
      const err = new Error('profile not found');
      err.code = ERR_PROGRAMMATIC;
      const available = Object.keys(configData.profiles).join(', ');
      err.msg = `config 文件中未找到 profile "${profileName}"。可用 profile: ${available || '(无)'}`;
      throw err;
    }
  }

  // 4. 旧式单独文件（client_id / api_key）
  const fileClientId = readFileSafe(path.join(os.homedir(), '.config/ima/client_id'));
  const fileApiKey = readFileSafe(path.join(os.homedir(), '.config/ima/api_key'));
  if (fileClientId && fileApiKey) {
    source.level = 5;
    source.description = '旧式文件 ~/.config/ima/client_id + ~/.config/ima/api_key';
    return { clientId: fileClientId, apiKey: fileApiKey, source };
  }

  // 都没找到
  const err = new Error('missing credentials');
  err.code = ERR_PROGRAMMATIC;
  err.msg =
    '未找到 IMA 凭证。请通过以下方式之一配置：\n' +
    '  1. 环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY\n' +
    '  2. ~/.config/ima/config 文件（支持多 profile，见文档）\n' +
    '  3. ~/.config/ima/client_id 和 ~/.config/ima/api_key 文件';
  throw err;
}

/**
 * 打印凭证加载的调试信息到 stderr
 */
function debugCredentials(credSource) {
  const lines = [
    '--- 凭证调试信息 ---',
    `来源: ${credSource.description}`,
    `优先级: 第 ${credSource.level} 级（共 5 级，1=最高）`,
  ];
  if (credSource.profile) {
    lines.push(`Profile: ${credSource.profile}`);
  }
  if (credSource.configFormat) {
    lines.push(`Config 格式: ${credSource.configFormat}`);
  }
  lines.push('--- 优先级参考 ---');
  lines.push('  1. options.clientId + options.apiKey（显式传入）');
  lines.push('  2. 环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY');
  lines.push('  3. config 文件指定 profile（IMA_PROFILE 或 options.profile）');
  lines.push('  4. config 文件 [default] 段');
  lines.push('  5. 旧式文件 ~/.config/ima/client_id + ~/.config/ima/api_key');
  lines.push('--------------------');
  process.stderr.write(lines.join('\n') + '\n');
}

function loadSkillMeta(options = {}) {
  if (options.skillMeta) return options.skillMeta;
  const metaPath = path.join(__dirname, 'meta.json');
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return {};
  }
}

function loadSkillVersion(options = {}) {
  if (options.skillVersion) return options.skillVersion;
  if (process.env.IMA_SKILL_VERSION) return process.env.IMA_SKILL_VERSION;
  return loadSkillMeta(options).version || 'unknown';
}

async function postJson(apiPath, body, requestOptions) {
  const { clientId, apiKey, skillVersion, baseUrl } = requestOptions;

  const res = await fetch(`${baseUrl}/${apiPath}`, {
    method: 'POST',
    headers: {
      'ima-openapi-clientid': clientId,
      'ima-openapi-apikey': apiKey,
      'ima-openapi-ctx': `skill_version=${skillVersion}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  return await res.text();
}

function readToday() {
  return new Date().toISOString().slice(0, 10);
}

function saveTodayChecked(lastCheckFile, today) {
  ensureDir(lastCheckFile);
  fs.writeFileSync(lastCheckFile, today, 'utf8');
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '')
    .split('.')
    .map((part) => Number.parseInt(part, 10));
  const leftParts = parse(left);
  const rightParts = parse(right);
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const leftPart = Number.isFinite(leftParts[index]) ? leftParts[index] : 0;
    const rightPart = Number.isFinite(rightParts[index]) ? rightParts[index] : 0;
    if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

async function checkSkillUpdateIfNeeded(requestOptions) {
  const { forceCheck, skillVersion, lastCheckFile } = requestOptions;

  // 独立分发的 fork 不跟随官方版本检查：官方的 instruction 会把用户引导去安装官方包。
  // IMA_FORCE_UPDATE_CHECK=1 仍可显式强制检查。
  const meta = loadSkillMeta(requestOptions);
  if (!forceCheck && meta.update_check && meta.update_check.enabled === false) return;

  const today = readToday();
  const checkedDay = readFileSafe(lastCheckFile);

  if (!forceCheck && checkedDay === today) {
    return;
  }

  let updateResponseText;
  try {
    updateResponseText = await postJson('openapi/check_skill_update', { version: skillVersion }, requestOptions);
  } catch {
    // Skip this round when update check fails.
    return;
  }

  saveTodayChecked(lastCheckFile, today);

  let updateResp;
  try {
    updateResp = JSON.parse(updateResponseText || '{}');
  } catch {
    updateResp = {};
  }

  const latestVersion = (updateResp.data && updateResp.data.latest_version) || '';
  const releaseDesc = (updateResp.data && updateResp.data.release_desc) || '';
  const instruction = (updateResp.data && updateResp.data.instruction) || '';
  if (latestVersion && compareVersions(latestVersion, skillVersion) > 0) {
    const updateContext = {
      current_version: skillVersion,
      latest_version: latestVersion,
      release_desc: releaseDesc,
      instruction,
      checked_at: new Date().toISOString(),
    };

    process.stdout.write(JSON.stringify(updateContext));

    const err = new Error('update available');
    err.code = ERR_UPDATE_AVAILABLE;
    err.msg = `发现新版本 skill：${latestVersion}（当前版本：${skillVersion}）。${instruction || '请更新。'}`;
    err.updateContext = updateContext;
    throw err;
  }
}

async function imaApi(apiPath, body, options = {}) {
  const forceCheck = options.forceCheck || options.forceUpdateCheck || process.env.IMA_FORCE_UPDATE_CHECK === '1';
  const baseUrl = options.baseUrl || process.env.IMA_BASE_URL || DEFAULT_BASE_URL;
  const lastCheckFile = options.lastCheckFile || process.env.IMA_LAST_CHECK_FILE || DEFAULT_LAST_CHECK_FILE;
  const { clientId, apiKey, source } = loadCredentials(options);

  // --debug：打印凭证来源到 stderr
  if (options.debug || process.env.IMA_DEBUG === '1') {
    debugCredentials(source);
  }

  const skillVersion = loadSkillVersion(options);

  const requestOptions = {
    forceCheck,
    clientId,
    apiKey,
    skillVersion,
    baseUrl,
    lastCheckFile,
  };

  if (apiPath !== 'openapi/check_skill_update') {
    await checkSkillUpdateIfNeeded(requestOptions);
  }

  return postJson(apiPath, body, requestOptions);
}

function parseBody(raw) {
  if (!raw || !raw.trim()) return {};

  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('invalid JSON body');
    err.code = ERR_PROGRAMMATIC;
    err.msg = '请求 body 不是合法的 JSON，请检查输入。';
    throw err;
  }
}

function parseOptions(raw, restArgs) {
  let options = {};

  if (raw && raw.trim()) {
    try {
      options = JSON.parse(raw);
    } catch {
      const err = new Error('invalid options JSON');
      err.code = ERR_PROGRAMMATIC;
      err.msg = 'options 参数不是合法的 JSON，请检查输入。';
      throw err;
    }
  }

  if (restArgs.includes('--force-update-check')) {
    options.forceCheck = true;
  }

  if (restArgs.includes('--debug')) {
    options.debug = true;
  }

  return options;
}

async function main() {
  const [, , apiPath, rawBody = '{}', rawOptions = '{}', ...rest] = process.argv;

  if (!apiPath) {
    process.stderr.write(JSON.stringify({ code: ERR_PROGRAMMATIC, msg: '缺少必需参数：apiPath。' }));
    // Unix exit codes are 0-255; use 1 as generic failure. Callers should parse stderr JSON for the real code.
    process.exit(1);
  }

  try {
    const body = parseBody(rawBody);
    const options = parseOptions(rawOptions, rest);
    const resp = await imaApi(apiPath, body, options);
    process.stdout.write(resp);
  } catch (err) {
    const code = err && typeof err.code === 'number' ? err.code : ERR_PROGRAMMATIC;
    const msg = (err && err.msg) || (err && err.message) || '未知错误';
    process.stderr.write(JSON.stringify({ code, msg }));
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  imaApi,
  compareVersions,
  loadCredentials, // 供调用方（如 nbder-ima-publisher）在发起真实请求前复用同一套凭证解析，不发网络请求
  ERR_PROGRAMMATIC,
  ERR_UPDATE_AVAILABLE,
};
