/**
 * IMA Copilot API SDK
 *
 * 封装 IMA Copilot 的 SSE 流式问答 API，提供统一的客户端接口。
 *
 * 设计原则:
 * - 零外部依赖（纯 Node.js 内置模块）
 * - 支持 token 自动刷新（集成 auto-refresh-cookie 逻辑）
 * - 流式 + 非流式两种调用方式
 * - 完整错误码映射
 *
 * 使用示例:
 *
 *   const { ImaClient } = require('./ima-sdk.cjs');
 *
 *   const ima = new ImaClient({
 *     capturedRequestFile: './captured-qa-request.json',
 *     autoRefresh: true,
 *   });
 *   await ima.init();
 *
 *   // 非流式：返回完整回答
 *   const answer = await ima.ask('你好');
 *   console.log(answer);
 *
 *   // 流式：逐块输出
 *   for await (const chunk of ima.askStream('讲个笑话')) {
 *     process.stdout.write(chunk);
 *   }
 *
 *   // 多轮对话（复用 session）
 *   const session = ima.createSession({ modelId: 'official_3000' });
 *   await session.ask('我叫小明');      // 第一轮
 *   await session.ask('我叫什么？');    // 第二轮（上下文保持）
 *
 *   // 获取模型列表
 *   const models = await ima.getModels();
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

// ==================== 错误码映射 ====================

const ERROR_CODES = {
  0: 'Success',
  3: 'RequestInvalid',           // 实测：无效 session / 字段名错误 / 并发限流
  41: 'LoginExpired',
  999: 'RetUnknown',
  996: 'CallNativeTimeout',
  1000: 'BadRequest',
  1100: 'AuthError',
  1101: 'AuthNeedRefresh',
  1102: 'NotBetaUser',
  1203: 'PDFNeedPwd',
  1204: 'PDFPwdError',
  1300: 'InvalidSource',
  1301: 'FrequencyLimit',
  1302: 'FileParsing',
  1307: 'SourceShort',
  1400: 'GptError',
  1402: 'GptExpired',
  1403: 'GptEmptyContent',
  1404: 'GptRefuse',
  1407: 'GptWaitFileParse',
  1412: 'PodcastGenerateFailed',
  1414: 'SoundRecordingEmpty',
  1415: 'GenQuizErr',
  3001: 'SecurityError',
  3002: 'RedHeader',
  3003: 'HitBlacklist',
  4001: 'AgentTaskStopped',
  5001: 'CopilotStartTokenLimit',
  100002: 'ExceedMemberCountLimit',
  102002: 'CopilotQuotaExhausted',
  110030: 'TokenRefreshError',
  110031: 'TokenRefreshErrorV2',
  110037: 'ERR_CODE_ACCOUNT_BANNED',
  110039: 'ERR_CODE_BIND_ACCOUNT_NOT_MATCH',
  20001: 'ErrSessionExpireOrNotExist',
  200201: 'ErrSessionExpireOrNotExist',
  600001: 'TokenExpired',
  300001: 'ServerInternalError',
  40030: 'AccountInvalid',
};

const CRYPTO_ERROR_CODES = {
  20004: 'ErrRejectPlain',
  20005: 'ErrCryptoFail',
  20006: 'ErrCryptoTokenExpire',
};

class ImaError extends Error {
  constructor(code, message, details = {}) {
    const name = ERROR_CODES[code] || CRYPTO_ERROR_CODES[code] || 'Unknown';
    super(`[${code}] ${name}: ${message || ''}`.trim());
    this.name = 'ImaError';
    this.code = code;
    this.codeName = name;
    this.details = details;
  }

  get isAuthError() {
    return [41, 600001, 110030, 110031, 110037, 110039, 40030].includes(this.code);
  }

  get isRetryable() {
    return [999, 300001, -6, -20].includes(this.code);
  }

  get isRateLimited() {
    return this.code === 3 && (this.details.msg?.includes('太快') || false);
  }
}

// ==================== BKN + Cookie 工具 ====================

function calcBkn(token) {
  let t = 5381;
  for (let n = 0, r = token.length; n < r; ++n) {
    t += (t << 5) + token.charCodeAt(n);
  }
  return t & 2147483647;
}

function parseCookies(cookieStr) {
  const m = {};
  cookieStr.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) m[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  });
  return m;
}

function patchCookieString(original, newToken, newRefreshToken) {
  const cookies = parseCookies(original);
  if (newToken) cookies['IMA-TOKEN'] = newToken;
  if (newRefreshToken) cookies['IMA-REFRESH-TOKEN'] = newRefreshToken;
  return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
}

// ==================== Token 管理（从 auto-refresh-cookie.cjs 提取） ====================

function decryptPreferences(userDataDir) {
  const localStatePath = path.join(userDataDir, 'Local State');
  const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
  if (!fs.existsSync(localStatePath)) throw new ImaError(-11, `Local State 不存在: ${localStatePath}`);
  if (!fs.existsSync(prefsPath)) throw new ImaError(-11, `Preferences 不存在: ${prefsPath}`);

  const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
  const preferences = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));

  const encryptedKeyB64 = localState?.os_crypt?.encrypted_key;
  if (!encryptedKeyB64) throw new ImaError(-11, 'os_crypt.encrypted_key 缺失');

  const wxlogin = preferences?.tencent?.wxlogin;
  if (!wxlogin) throw new ImaError(-11, 'tencent.wxlogin 缺失（未登录）');

  const accountMeta = JSON.parse(wxlogin.account_meta);
  const accountSecretEncrypted = wxlogin.account_secret_encrypted;

  // DPAPI 解密主密钥
  const encryptedKey = Buffer.from(encryptedKeyB64, 'base64');
  if (encryptedKey.subarray(0, 5).toString('utf8') !== 'DPAPI') {
    throw new ImaError(-11, '主密钥前缀非 DPAPI');
  }
  const keyData = encryptedKey.subarray(5);
  const psScript = `Add-Type -AssemblyName System.Security; $e = [Convert]::FromBase64String('${keyData.toString('base64')}'); $d = [Security.Cryptography.ProtectedData]::Unprotect($e, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($d)`;
  const masterKey = Buffer.from(
    execSync(`powershell -NoProfile -EncodedCommand ${Buffer.from(psScript, 'utf16le').toString('base64')}`, { encoding: 'utf8' }).trim(),
    'base64'
  );

  // AES-256-GCM 解密
  const encSecret = Buffer.from(accountSecretEncrypted, 'base64');
  if (encSecret.subarray(0, 3).toString('utf8') !== 'v10') {
    throw new ImaError(-11, 'secret 前缀非 v10');
  }
  const nonce = encSecret.subarray(3, 15);
  const ciphertext = encSecret.subarray(15, -16);
  const tag = encSecret.subarray(-16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, nonce);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');

  let secret = {};
  try { secret = JSON.parse(decrypted); } catch { /* token as raw string */ }

  return {
    userId: accountMeta.user_id || '',
    guid: accountMeta?.user_info?.open_info?.guid || '',
    nickname: accountMeta?.user_info?.open_info?.nickname || '',
    idType: accountMeta.id_type || 0,
    tokenType: accountMeta.token_type || 0,
    token: secret.token || secret.access_token || '',
    refreshToken: secret.refresh_token || secret.refreshToken || '',
    tokenValidTime: secret.token_valid_time || accountMeta.token_valid_time || 0,
    refreshTokenValidTime: secret.refresh_token_valid_time || accountMeta.refresh_token_valid_time || 0,
  };
}

function scanInstances(instancesDir) {
  const results = [];
  if (!fs.existsSync(instancesDir)) return results;
  for (const entry of fs.readdirSync(instancesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('UserData')) continue;
    try {
      const account = decryptPreferences(path.join(instancesDir, entry.name));
      results.push({ dir: path.join(instancesDir, entry.name), instance: entry.name.replace('UserData', ''), account });
    } catch { /* skip */ }
  }
  return results;
}

// ==================== SSE 解析 ====================

function parseSSEEvents(text) {
  const events = [];
  for (const chunk of text.split('\n\n')) {
    if (!chunk.trim()) continue;
    const event = { event: '', data: '' };
    for (const line of chunk.split('\n')) {
      if (line.startsWith('event:')) event.event = line.substring(6).trim();
      else if (line.startsWith('data:')) event.data += (event.data ? '\n' : '') + line.substring(5).trim();
    }
    if (event.event || event.data) events.push(event);
  }
  return events;
}

function extractAnswerText(events) {
  let text = '';
  for (const e of events) {
    if (e.event === 'MESSAGE' && e.data) {
      try { const d = JSON.parse(e.data); if (d.Text) text += d.Text; } catch {}
    }
  }
  return text;
}

function extractServerModel(events) {
  let model = { model_id: '?', model_type: '?', model_name: '?' };
  for (const e of events) {
    if (!e.data) continue;
    try {
      const d = JSON.parse(e.data);
      if (e.event === 'TASKS' && d.task_infos) {
        for (const t of d.task_infos) {
          const mi = t.set_chat_input_task?.model_info;
          if (mi) {
            if (mi.model_id) model.model_id = mi.model_id;
            if (mi.model_type !== undefined) model.model_type = mi.model_type;
            if (mi.model_name) model.model_name = mi.model_name;
          }
        }
      }
      if (e.event === 'QA_START' && d.model_type !== undefined && model.model_type === '?') {
        model.model_type = d.model_type;
      }
    } catch {}
  }
  return model;
}

function extractCompletedCode(events) {
  for (const e of events) {
    if (e.event === 'COMPLETED' && e.data) {
      try { const d = JSON.parse(e.data); return { code: d.Code, msg: d.Msg || '', debugProfile: d.DebugProfile }; } catch {}
    }
  }
  return { code: null, msg: '' };
}

function extractSuggestQuestions(events) {
  const suggestions = [];
  for (const e of events) {
    if (e.event === 'SUGGEST_QUESTION' && e.data) {
      try { const arr = JSON.parse(e.data); if (Array.isArray(arr)) suggestions.push(...arr); } catch {}
    }
  }
  return suggestions;
}

// ==================== 默认配置 ====================

const DEFAULT_CONFIG = {
  sseUrl: 'https://ima.qq.com/cgi-bin/assistant/qa',
  modelUrl: 'https://ima.qq.com/cgi-bin/model_manage/get_models',
  initSessionUrl: 'https://ima.qq.com/cgi-bin/session_logic/init_session',
  extensionVersion: '5.5.10',
  defaultModelId: 'official_3000',
  freeModelTypeMap: {
    official_0: 0, official_1: 1, official_2: 2,
    official_3: 3, official_3000: 3000, official_3001: 3001,
  },
  paidModelType: 110000,
  paidModelPrefix: 'official_paid_',
  timeout: 60000,
};

// ==================== ImaClient 核心客户端 ====================

class ImaClient {
  /**
   * @param {Object} opts
   *   - capturedRequestFile: 捕获的请求文件路径（提供 cookie + 请求模板）
   *   - instancesDir: instances 目录路径（用于 token 自动刷新）
   *   - autoRefresh: 是否启用 token 自动刷新（默认 true）
   *   - modelId: 默认模型 ID
   *   - timeout: 请求超时（毫秒）
   */
  constructor(opts = {}) {
    this.opts = { ...DEFAULT_CONFIG, ...opts };
    this.cookieStr = '';
    this.headers = {};
    this.bodyTemplate = null;
    this.sessionId = null;
    this._initialized = false;
    this._lastRefresh = 0;
  }

  /**
   * 初始化：加载 captured-qa-request.json，如果 autoRefresh 则刷新 token
   */
  async init() {
    const capFile = this.opts.capturedRequestFile;
    if (!capFile || !fs.existsSync(capFile)) {
      throw new ImaError(-11, `捕获文件不存在: ${capFile}`);
    }

    const captured = JSON.parse(fs.readFileSync(capFile, 'utf8'));
    this.headers = { ...(captured.headers || {}) };
    delete this.headers.host;
    delete this.headers['content-length'];
    delete this.headers.connection;
    delete this.headers['accept-encoding'];

    this.cookieStr = this.headers['x-ima-cookie'] || this.headers['X-IMA-COOKIE'] || '';
    if (!this.cookieStr) throw new ImaError(-11, '捕获文件中无 x-ima-cookie');

    this.bodyTemplate = JSON.parse(captured.body);
    this.sessionId = this.bodyTemplate.session_id;

    if (this.opts.autoRefresh) {
      await this.refreshToken();
    }

    this._updateBkn();
    this._initialized = true;
    return this;
  }

  /**
   * 刷新 token：从 Preferences 解密最新 token，注入到 cookie
   * 如果 token 已过期但 refresh_token 有效，打印警告但不抛异常（使用旧 cookie 尝试）
   * 如果 refresh_token 也过期，抛出异常
   */
  async refreshToken() {
    if (!this.opts.instancesDir) {
      // 无法刷新，直接返回（使用捕获时的 cookie）
      return;
    }

    const cookies = parseCookies(this.cookieStr);
    const uid = cookies['IMA-UID'];

    // 找到匹配的实例
    let account = null;
    if (this.opts.instance) {
      try {
        account = decryptPreferences(path.join(this.opts.instancesDir, `UserData${this.opts.instance}`));
      } catch (e) {
        throw new ImaError(-11, `解密实例 UserData${this.opts.instance} 失败: ${e.message}`);
      }
    } else {
      const instances = scanInstances(this.opts.instancesDir);
      const match = instances.find(i => i.account.userId === uid);
      if (match) account = match.account;
    }

    if (!account) {
      // 找不到实例，保持原 cookie
      return;
    }

    const now = Math.floor(Date.now() / 1000);

    // refresh_token 过期 → 必须重新登录
    if (account.refreshTokenValidTime > 0 && now > account.refreshTokenValidTime) {
      throw new ImaError(41, 'refresh_token 已过期，请在 IMA 客户端重新登录');
    }

    // token 过期但 refresh_token 有效 → 警告但不抛异常，使用旧 cookie 尝试
    // 服务器可能仍有缓存，或者旧 cookie 还在宽限期内
    if (account.tokenValidTime > 0 && now > account.tokenValidTime) {
      // 不抛异常，只打印警告 — 让调用方决定是否继续
      if (this.opts.warnOnExpired !== false) {
        console.warn(`[SDK WARN] token 已过期 (${new Date(account.tokenValidTime * 1000).toISOString()})，请启动 IMA 客户端触发 native refreshToken`);
        console.warn('[SDK WARN] 使用旧 cookie 继续，可能收到 600001 TokenExpired 错误');
      }
      // 如果新 token 与旧 token 不同（IMA 刚刷新过），仍然注入
      const currentToken = cookies['IMA-TOKEN'] || '';
      if (account.token && account.token !== currentToken) {
        const newCookie = patchCookieString(this.cookieStr, account.token, account.refreshToken);
        this.cookieStr = newCookie;
        this.headers['x-ima-cookie'] = newCookie;
        this._lastRefresh = Date.now();
      }
      return;
    }

    // token 有效，注入新 token
    const newCookie = patchCookieString(this.cookieStr, account.token, account.refreshToken);
    this.cookieStr = newCookie;
    this.headers['x-ima-cookie'] = newCookie;
    this._lastRefresh = Date.now();
  }

  /**
   * 检查 token 是否即将过期（5 分钟内）
   */
  isTokenExpiringSoon() {
    if (!this.opts.instancesDir) return false;
    const cookies = parseCookies(this.cookieStr);
    const uid = cookies['IMA-UID'];
    const instances = scanInstances(this.opts.instancesDir);
    const match = instances.find(i => i.account.userId === uid);
    if (!match) return false;
    const now = Math.floor(Date.now() / 1000);
    return (match.account.tokenValidTime - now) < 300;
  }

  _updateBkn() {
    const cookies = parseCookies(this.cookieStr);
    const token = cookies['IMA-TOKEN'] || '';
    if (token) this.headers['x-ima-bkn'] = String(calcBkn(token));
  }

  _getModelType(modelId) {
    if (!modelId) return this.opts.freeModelTypeMap[this.opts.defaultModelId] ?? this.opts.paidModelType;
    if (this.opts.freeModelTypeMap[modelId] !== undefined) return this.opts.freeModelTypeMap[modelId];
    if (modelId.startsWith(this.opts.paidModelPrefix)) return this.opts.paidModelType;
    return this.opts.paidModelType; // 未知模型默认用付费 type
  }

  _buildBody(question, options = {}) {
    const modelId = options.modelId || this.opts.defaultModelId;
    const modelType = options.modelType ?? this._getModelType(modelId);
    return {
      ...this.bodyTemplate,
      question,
      client_id: crypto.randomUUID(),
      session_id: options.sessionId || this.sessionId || `sdk-${Date.now().toString(36)}`,
      model_info: {
        model_id: modelId,
        model_type: modelType,
        enable_enhancement: options.enableEnhancement ?? false,
      },
      is_retry: options.isRetry ?? true,
    };
  }

  /**
   * 获取模型列表
   */
  async getModels() {
    const headers = { ...this.headers, Accept: 'application/json' };
    const resp = await fetch(this.opts.modelUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scene: 0 }),
    });
    const text = await resp.text();
    const json = JSON.parse(text);
    if (json.models && Array.isArray(json.models)) {
      return json.models.map(m => ({
        modelId: m.model_id || m.modelId,
        modelType: m.model_type !== undefined ? m.model_type : m.modelType,
        modelName: m.model_name || m.modelName || m.name,
        isDefault: m.is_default || m.isDefault || false,
      }));
    }
    return [];
  }

  /**
   * 初始化新会话
   * 注意：init_session 要求完整的 env_info，缺字段会报 Code:51
   * 如果失败，回退到使用捕获的 session_id 或随机生成
   */
  async initSession() {
    const headers = { ...this.headers, Accept: 'application/json' };
    const cookies = parseCookies(this.cookieStr);
    const body = JSON.stringify({
      scene: 0,
      robot_type: 0,
      env_info: {
        platform: 1,
        client_type: 256021,
        version: this.opts.extensionVersion,
        guid: cookies['IMA-GUID'] || '',
        user_id: cookies['IMA-UID'] || '',
        id_type: Number(cookies['UID-TYPE']) || 0,
        token_type: Number(cookies['TOKEN-TYPE']) || 0,
      },
    });
    try {
      const resp = await fetch(this.opts.initSessionUrl, { method: 'POST', headers, body });
      const json = await resp.json();
      if (json.code === 0 && json.session_id) {
        this.sessionId = json.session_id;
        return json.session_id;
      }
    } catch {
      // 网络错误等，回退
    }
    // 回退：复用捕获的 session_id 或生成新的
    this.sessionId = this.sessionId || `sdk-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    return this.sessionId;
  }

  /**
   * 非流式问答：返回完整回答文本
   * @returns {Object} { answer, model, suggestions, code, raw }
   */
  async ask(question, options = {}) {
    const result = await this._sendSSE(question, options);
    return {
      answer: result.answer,
      model: result.serverModel,
      suggestions: result.suggestions,
      code: result.code,
      msg: result.msg,
      events: result.events,
      elapsed: result.elapsed,
    };
  }

  /**
   * 流式问答：异步迭代器，逐块返回文本
   * @yields {string} 文本块
   */
  async *askStream(question, options = {}) {
    const body = this._buildBody(question, options);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.opts.timeout);

    try {
      const resp = await fetch(this.opts.sseUrl, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const trpcRet = resp.headers.get('trpc-func-ret');
      if (trpcRet && Number(trpcRet) !== 0) {
        throw new ImaError(Number(trpcRet), `HTTP ${resp.status}`);
      }

      if (resp.status !== 200) {
        const text = await resp.text();
        throw new ImaError(resp.status, `HTTP ${resp.status}: ${text.substring(0, 200)}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let code = null;
      let msg = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';

        for (const chunk of chunks) {
          if (!chunk.trim()) continue;
          const event = { event: '', data: '' };
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) event.event = line.substring(6).trim();
            else if (line.startsWith('data:')) event.data += (event.data ? '\n' : '') + line.substring(5).trim();
          }

          if (event.event === 'MESSAGE' && event.data) {
            try { const d = JSON.parse(event.data); if (d.Text) yield d.Text; } catch {}
          }

          if (event.event === 'COMPLETED' && event.data) {
            try { const d = JSON.parse(event.data); code = d.Code; msg = d.Msg || ''; } catch {}
          }
        }
      }

      // 处理剩余缓冲区
      if (buffer.trim()) {
        const event = { event: '', data: '' };
        for (const line of buffer.split('\n')) {
          if (line.startsWith('event:')) event.event = line.substring(6).trim();
          else if (line.startsWith('data:')) event.data += (event.data ? '\n' : '') + line.substring(5).trim();
        }
        if (event.event === 'MESSAGE' && event.data) {
          try { const d = JSON.parse(event.data); if (d.Text) yield d.Text; } catch {}
        }
        if (event.event === 'COMPLETED' && event.data) {
          try { const d = JSON.parse(event.data); code = d.Code; msg = d.Msg || ''; } catch {}
        }
      }

      if (code !== null && code !== 0) {
        throw new ImaError(code, msg || '请求失败', { msg });
      }
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof ImaError) throw err;
      if (err.name === 'AbortError') throw new ImaError(-5, '请求超时');
      throw new ImaError(-2, err.message);
    }
  }

  /**
   * 创建会话对象（支持多轮对话）
   */
  createSession(opts = {}) {
    return new Session(this, opts);
  }

  /**
   * 内部：发送 SSE 请求并解析完整响应
   */
  async _sendSSE(question, options = {}) {
    // 检查 token 是否即将过期
    if (this.opts.autoRefresh && this.isTokenExpiringSoon()) {
      await this.refreshToken();
      this._updateBkn();
    }

    const body = this._buildBody(question, options);
    const startTime = Date.now();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.opts.timeout);

    try {
      const resp = await fetch(this.opts.sseUrl, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const trpcRet = resp.headers.get('trpc-func-ret');
      if (trpcRet && Number(trpcRet) !== 0) {
        throw new ImaError(Number(trpcRet), `HTTP ${resp.status}`);
      }

      if (resp.status !== 200) {
        const text = await resp.text();
        throw new ImaError(resp.status, `HTTP ${resp.status}: ${text.substring(0, 200)}`);
      }

      // 读取完整响应
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        fullText += decoder.decode(value, { stream: true });
      }

      const events = parseSSEEvents(fullText);
      const answer = extractAnswerText(events);
      const serverModel = extractServerModel(events);
      const completed = extractCompletedCode(events);
      const suggestions = extractSuggestQuestions(events);
      const elapsed = Date.now() - startTime;

      // 检测业务错误
      if (completed.code !== null && completed.code !== 0) {
        throw new ImaError(completed.code, completed.msg, { msg: completed.msg, answer, events: events.length });
      }

      // 检测模型降级
      const requestedModel = body.model_info.model_id;
      const fallback = serverModel.model_id !== '?' && serverModel.model_id !== requestedModel;

      return {
        answer,
        serverModel,
        suggestions,
        code: completed.code,
        msg: completed.msg,
        events: events.length,
        elapsed,
        fallback,
        fallbackFrom: requestedModel,
        fallbackTo: serverModel.model_id,
      };
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof ImaError) throw err;
      if (err.name === 'AbortError') throw new ImaError(-5, `请求超时 (${this.opts.timeout / 1000}s)`);
      throw new ImaError(-2, err.message);
    }
  }

  // ==================== 知识库管理 API（P2 逆向 + P3 整合） ====================

  /**
   * 通用 IMA API 调用（非 SSE，JSON 请求/响应）
   *
   * 路径规则：
   *   - 完整 URL（以 http 开头）→ 直接用
   *   - 以 'openapi/' 开头 → 走 OpenAPI 域 https://ima.qq.com/openapi/...
   *     （OpenAPI 域需要 ima-openapi-clientid/apikey header 鉴权，cookie 调不通）
   *   - 其它路径 → 走 cookie 鉴权域 https://ima.qq.com/cgi-bin/...
   *
   * @param {string} path - 接口路径（如 'knowledge_tab_reader/get_knowledge_base_list' 或 'openapi/wiki/v1/get_knowledge_base_list'）
   * @param {Object} params - 请求体
   * @returns {Object} 解析后的 JSON 响应
   */
  async _callApi(path, params = {}) {
    const headers = { ...this.headers, Accept: 'application/json' };
    let url;
    if (path.startsWith('http')) {
      url = path;
    } else if (path.startsWith('openapi/')) {
      // OpenAPI 域：路径本身就是 openapi/...，拼到根域名下
      url = `https://ima.qq.com/${path}`;
    } else {
      // cookie 鉴权域
      url = `https://ima.qq.com/cgi-bin/${path}`;
    }

    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });

    const trpcRet = resp.headers.get('trpc-func-ret');
    if (trpcRet && Number(trpcRet) !== 0) {
      throw new ImaError(Number(trpcRet), `HTTP ${resp.status}`);
    }

    const text = await resp.text();
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text.substring(0, 500) };
    }
  }

  /**
   * 获取知识库列表（单页，cursor 分页）
   *
   * 请求/响应结构来自前端逆向并经 scripts/count-kb.cjs 实测验证：
   *   请求体 { params: [{ type, cursor, limit }] }
   *   响应   { results: [{ knowledge_base_list, is_end, next_cursor }] }
   *
   * @param {Object} opts - { type, cursor, limit }
   *   - type: 1001=我的, 1002=共享给我的, 1003=已订阅知识号, 3=付费订阅/旧版加入
   * @returns {{ list: Array, isEnd: boolean, nextCursor: string }}
   */
  async getKnowledgeBaseList(opts = {}) {
    const { type = 1003, cursor = '', limit = 50 } = opts;
    const result = await this._callApi('knowledge_tab_reader/get_knowledge_base_list', {
      params: [{ type, cursor, limit }],
    });
    const page = result.results?.[0] || {};
    return {
      list: page.knowledge_base_list || [],
      isEnd: page.is_end === true,
      nextCursor: page.next_cursor || '',
    };
  }

  /**
   * 获取指定 type 的全部知识库（自动翻完所有页）
   * @param {Object} opts - { type, limit, maxPages }
   * @returns {Array} 知识库列表
   */
  async getAllKnowledgeBases(opts = {}) {
    const { type = 1003, limit = 50, maxPages = 100 } = opts;
    const all = [];
    let cursor = '';

    for (let page = 0; page < maxPages; page++) {
      const { list, isEnd, nextCursor } = await this.getKnowledgeBaseList({ type, cursor, limit });
      all.push(...list);
      if (isEnd || list.length === 0 || !nextCursor) break;
      cursor = nextCursor;
    }

    return all;
  }

  /**
   * 获取知识库详情
   */
  async getKnowledgeBase(kbId) {
    const result = await this._callApi('knowledge_tab_reader/get_knowledge_base', {
      knowledge_base_id: kbId,
    });
    return result.data || result;
  }

  /**
   * 创建知识库
   * @param {Object} opts - { name, description, type }
   */
  async createKnowledgeBase(opts) {
    const result = await this._callApi('knowledge_tab_writer/create_knowledge_base', {
      name: opts.name,
      description: opts.description || '',
      type: opts.type || 1,
    });
    return result.data || result;
  }

  /**
   * 删除知识库
   */
  async deleteKnowledgeBase(kbId) {
    return this._callApi('knowledge_tab_writer/delete_knowledge_base', {
      knowledge_base_id: kbId,
    });
  }

  /**
   * 更新知识库基本信息
   * @param {Object} opts - { id, currentName, updateFields, name, description, recommendedQuestions }
   */
  async updateKnowledgeBaseInfo(opts) {
    return this._callApi('knowledge_tab_writer/update_basic_info', {
      id: opts.id,
      current_name: opts.currentName,
      update_fields: opts.updateFields || [1, 3, 4],
      name: opts.name,
      description: opts.description,
      recommended_questions: opts.recommendedQuestions || [],
    });
  }

  /**
   * 创建笔记（导入文档）
   * @param {Object} opts - { title, content, contentFormat }
   *   - contentFormat: 1=Markdown
   * @returns {string} note_id
   */
  async createNote(opts) {
    const result = await this._callApi('openapi/note/v1/import_doc', {
      title: opts.title,
      content: opts.content,
      content_format: opts.contentFormat || 1,
    });
    const noteId = result.note_id || result.data?.note_id || result.data?.id;
    if (!noteId) {
      throw new ImaError(-1, `创建笔记后未获得 note_id: ${JSON.stringify(result).substring(0, 200)}`);
    }
    return noteId;
  }

  /**
   * 添加知识到知识库
   * @param {Object} opts - { noteId, kbId, mediaType }
   *   - mediaType: 11=笔记
   */
  async addKnowledge(opts) {
    const { noteId, kbId, mediaType = 11 } = opts;
    return this._callApi('openapi/wiki/v1/add_knowledge', {
      media_type: mediaType,
      note_info: { content_id: noteId },
      knowledge_base_id: kbId,
    });
  }

  /**
   * 发布文章到知识号（createNote + addKnowledge 组合）
   * @param {Object} opts - { title, content, kbId, kbName }
   * @returns {Object} { noteId, result }
   */
  async publishToKnowledgeBase(opts) {
    const { title, content, kbId, kbName } = opts;
    const noteId = await this.createNote({ title, content });
    const result = await this.addKnowledge({ noteId, kbId });
    return { noteId, result, kbId, kbName };
  }

  /**
   * 获取知识列表
   * @param {Object} opts - { kbId, cursor, limit }
   */
  async getKnowledgeList(opts = {}) {
    const result = await this._callApi('knowledge_tab_reader/get_knowledge_list', {
      knowledge_base_id: opts.kbId,
      cursor: opts.cursor || '',
      limit: opts.limit || 20,
    });
    return result.data?.list || result.list || [];
  }

  /**
   * 删除知识条目
   */
  async deleteKnowledge(kbId, knowledgeId) {
    return this._callApi('knowledge_tab_writer/del_knowledge', {
      knowledge_base_id: kbId,
      knowledge_id: knowledgeId,
    });
  }

  // ==================== MCP 管理 API ====================

  /**
   * 获取已绑定的 MCP 列表
   * @param {Object} opts - { cursor, limit }
   */
  async getMcpList(opts = {}) {
    const result = await this._callApi('mcp_manage/list_bind_mcps', {
      cursor: opts.cursor || '',
      limit: opts.limit || 20,
    });
    return result.data?.list || result.list || [];
  }

  /**
   * 绑定 MCP 服务器
   */
  async bindMcp(mcpId) {
    const result = await this._callApi('mcp_manage/bind_mcp', { id: mcpId });
    return result.data || result;
  }

  /**
   * 解绑 MCP 服务器
   */
  async unbindMcp(mcpId) {
    const result = await this._callApi('mcp_manage/unbind_mcp', { id: mcpId });
    return result.data || result;
  }
}

// ==================== Session 会话管理 ====================

class Session {
  /**
   * @param {ImaClient} client
   * @param {Object} opts - { modelId, sessionId, enableEnhancement }
   */
  constructor(client, opts = {}) {
    this.client = client;
    this.modelId = opts.modelId || client.opts.defaultModelId;
    this.sessionId = opts.sessionId || null;
    this.enableEnhancement = opts.enableEnhancement ?? false;
    this.history = []; // { role, content, timestamp }
  }

  /**
   * 初始化新会话
   */
  async init() {
    this.sessionId = await this.client.initSession();
    return this.sessionId;
  }

  /**
   * 非流式问答（多轮上下文保持）
   */
  async ask(question) {
    if (!this.sessionId) {
      await this.init();
    }

    this.history.push({ role: 'user', content: question, timestamp: Date.now() });

    const result = await this.client.ask(question, {
      sessionId: this.sessionId,
      modelId: this.modelId,
      enableEnhancement: this.enableEnhancement,
    });

    this.history.push({ role: 'assistant', content: result.answer, timestamp: Date.now(), model: result.model });

    return result;
  }

  /**
   * 流式问答（多轮上下文保持）
   */
  async *askStream(question) {
    if (!this.sessionId) {
      await this.init();
    }

    this.history.push({ role: 'user', content: question, timestamp: Date.now() });

    let fullAnswer = '';
    for await (const chunk of this.client.askStream(question, {
      sessionId: this.sessionId,
      modelId: this.modelId,
      enableEnhancement: this.enableEnhancement,
    })) {
      fullAnswer += chunk;
      yield chunk;
    }

    this.history.push({ role: 'assistant', content: fullAnswer, timestamp: Date.now() });
  }

  /**
   * 切换模型
   */
  setModel(modelId) {
    this.modelId = modelId;
  }

  /**
   * 获取对话历史
   */
  getHistory() {
    return [...this.history];
  }

  /**
   * 清空历史（开始新对话）
   */
  clear() {
    this.history = [];
    this.sessionId = null;
  }
}

// ==================== 导出 ====================

module.exports = {
  ImaClient,
  Session,
  ImaError,
  ERROR_CODES,
  calcBkn,
  parseCookies,
  parseSSEEvents,
  extractAnswerText,
  extractServerModel,
  extractCompletedCode,
};
