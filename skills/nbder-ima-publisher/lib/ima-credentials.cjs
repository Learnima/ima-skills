#!/usr/bin/env node
/**
 * 判断 ima_api.cjs 能否解析到凭证——与真实调用走同一套逻辑，且不发网络请求。
 *
 * 背景：preFlightChecks 的目的是"在 AI 生成前发现问题，避免浪费生成成本"。
 * 原实现要求 publisher.openapi.clientId/apiKey 或环境变量必须显式存在，
 * 但 ima_api.cjs 自己还会按 ~/.config/ima/config（多 profile）→ 旧式单文件 兜底，
 * 于是出现"真实调用能成功、前置检查却拒绝"的矛盾。这里改为直接复用它的解析。
 *
 * 优先级：显式凭证 → 环境变量 → require(scriptPath).loadCredentials()
 * （nbder-ima-skill ≥ 1.1.10 导出）→ 旧版脚本未导出时退化为文件存在性检查。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function legacyFilesPresent(home) {
  const dir = path.join(home, '.config', 'ima');
  return fs.existsSync(path.join(dir, 'client_id')) && fs.existsSync(path.join(dir, 'api_key'));
}

/**
 * @returns {{ ok: boolean, source: string, reason?: string }}
 */
function hasResolvableCredentials({ clientId, apiKey, scriptPath, env = process.env, home = os.homedir() } = {}) {
  if (clientId && apiKey) return { ok: true, source: 'publisher.openapi 显式凭证' };

  const envId = env.IMA_CLIENT_ID || env.IMA_OPENAPI_CLIENTID;
  const envKey = env.IMA_API_KEY || env.IMA_OPENAPI_APIKEY;
  if (envId && envKey) return { ok: true, source: '环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY' };

  const configPresent = fs.existsSync(path.join(home, '.config', 'ima', 'config'));
  if (scriptPath && fs.existsSync(scriptPath)) {
    let mod;
    try {
      mod = require(path.resolve(scriptPath));
    } catch (err) {
      return { ok: false, source: 'none', reason: `ima_api.cjs 无法加载：${err.message}` };
    }
    if (typeof mod.loadCredentials === 'function') {
      try {
        const cred = mod.loadCredentials({});
        return { ok: true, source: (cred && cred.source && cred.source.description) || 'nbder-ima-skill 配置' };
      } catch (err) {
        return { ok: false, source: 'none', reason: (err && err.msg) || err.message || 'ima_api.cjs 未找到凭证' };
      }
    }
    // 旧版 ima_api.cjs 未导出 loadCredentials：只能做存在性检查
    if (configPresent) return { ok: true, source: '~/.config/ima/config（旧版 ima_api.cjs，仅检查文件存在）' };
  } else if (!scriptPath) {
    return { ok: false, source: 'none', reason: '未指定 ima_api.cjs 路径' };
  } else {
    return { ok: false, source: 'none', reason: `ima_api.cjs 不存在：${scriptPath}` };
  }

  if (legacyFilesPresent(home)) return { ok: true, source: '旧式文件 ~/.config/ima/client_id + api_key' };
  return {
    ok: false,
    source: 'none',
    reason: '未找到 IMA 凭证：请在 config.json 的 publisher.openapi 填入 clientId/apiKey，或设置环境变量，或按 nbder-ima-skill 说明创建 ~/.config/ima/config',
  };
}

module.exports = { hasResolvableCredentials, legacyFilesPresent };
