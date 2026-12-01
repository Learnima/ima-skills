#!/usr/bin/env node
/**
 * 知识号盘点脚本：统计当前 IMA 登录账号订阅的所有知识号
 *
 * 通过 cookie 鉴权域 /cgi-bin/knowledge_tab_reader/get_knowledge_base_list 拉取。
 * 自动从 IMA 客户端的 UserData 目录解密出 IMA-TOKEN，无需手动捕获 QA 请求。
 *
 * 拉取类型（来自前端逆向）：
 *   - type=1003  Subscribed（已订阅的知识号）= 公开订阅
 *   - type=3     DeprecatedJoin（旧版加入的）= 付费订阅（待确认）
 *
 * 用法:
 *   node scripts/count-kb.cjs                              # 默认 UserData010
 *   node scripts/count-kb.cjs --instance 020               # 指定 UserData020
 *   node scripts/count-kb.cjs --ima-dir "D:\path\to\UserData010"
 *   node scripts/count-kb.cjs --json                       # JSON 格式输出
 *   node scripts/count-kb.cjs --type 1003                  # 仅查公开订阅
 *
 * 依赖:
 *   - IMA 客户端已登录（UserData<id>/Default/Preferences 含 tencent.wxlogin）
 *   - 登录用户在 PowerShell 上下文中（DPAPI CurrentUser 才能解密）
 *   - IMA 客户端需要在运行中或最近触发过 QA 请求（token 需在服务端有效）
 *
 * 注意：若返回 code:41，说明 token 在服务端已失效，
 *       请打开 IMA 客户端随便问一句话触发 native token refresh，再重跑本脚本。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

// ==================== 路径解析 ====================

const DEFAULT_IMA_DIR = 'D:\\mydata\\instances\\ima\\UserData010';

// ==================== 参数解析 ====================

const args = process.argv.slice(2);
let jsonMode = false;
let imaDir = DEFAULT_IMA_DIR;
const typeFilter = new Set();

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json') {
    jsonMode = true;
  } else if (a === '--type' && args[i + 1]) {
    typeFilter.add(parseInt(args[++i], 10));
  } else if (a === '--instance' && args[i + 1]) {
    imaDir = `D:\\mydata\\instances\\ima\\UserData${args[++i]}`;
  } else if (a === '--ima-dir' && args[i + 1]) {
    imaDir = args[++i];
  } else if (a === '--help' || a === '-h') {
    console.log(`用法: node scripts/count-kb.cjs [options]

选项:
  --instance <id>     IMA 客户端实例编号（默认 010）
  --ima-dir <path>    直接指定 UserData 目录路径
  --type <N>          只查指定 type（可重复），默认查 1003+3
  --json              JSON 格式输出
  --help, -h          显示帮助

类型说明（来自前端逆向）:
  1001  Mine（我的知识库）
  1002  Shared（共享给我的）
  1003  Subscribed（已订阅的知识号 = 公开订阅）
  3     DeprecatedJoin（旧版加入的 = 付费订阅，待确认）`);
    process.exit(0);
  }
}

// 默认 type：1003 (公开订阅) + 3 (付费订阅/旧版加入)
const TYPES_TO_QUERY = typeFilter.size > 0 ? [...typeFilter] : [1003, 3];

const TYPE_LABELS = {
  1001: 'Mine（我的知识库）',
  1002: 'Shared（共享给我的）',
  1003: 'Subscribed（已订阅的知识号）',
  3: 'DeprecatedJoin（付费订阅/旧版加入的）',
};

// ==================== 解密工具 ====================

function decryptPreferences(userDataDir) {
  const localStatePath = path.join(userDataDir, 'Local State');
  const prefsPath = path.join(userDataDir, 'Default', 'Preferences');
  if (!fs.existsSync(localStatePath)) throw new Error(`Local State 不存在: ${localStatePath}`);
  if (!fs.existsSync(prefsPath)) throw new Error(`Preferences 不存在: ${prefsPath}`);

  const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
  const preferences = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));

  const encryptedKeyB64 = localState?.os_crypt?.encrypted_key;
  if (!encryptedKeyB64) throw new Error('os_crypt.encrypted_key 缺失');

  const wxlogin = preferences?.tencent?.wxlogin;
  if (!wxlogin) throw new Error('tencent.wxlogin 缺失（未登录）');

  const accountMeta = JSON.parse(wxlogin.account_meta);
  const accountSecretEncrypted = wxlogin.account_secret_encrypted;

  // DPAPI 解密主密钥
  const encryptedKey = Buffer.from(encryptedKeyB64, 'base64');
  if (encryptedKey.subarray(0, 5).toString('utf8') !== 'DPAPI') {
    throw new Error('主密钥前缀非 DPAPI');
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
    throw new Error('secret 前缀非 v10');
  }
  const nonce = encSecret.subarray(3, 15);
  const ciphertext = encSecret.subarray(15, -16);
  const tag = encSecret.subarray(-16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, nonce);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');

  let secret = {};
  try { secret = JSON.parse(decrypted); } catch { secret = { token: decrypted }; }

  return {
    userId: accountMeta.user_id || '',
    guid: accountMeta?.user_info?.open_info?.guid || '',
    nickname: accountMeta?.user_info?.open_info?.nickname || '',
    idType: accountMeta.id_type || 0,
    tokenType: accountMeta.token_type || 0,
    token: secret.token || secret.access_token || '',
    refreshToken: secret.refresh_token || secret.refreshToken || '',
    tokenValidTime: secret.token_valid_time || accountMeta.token_valid_time || 0,
  };
}

function calcBkn(token) {
  let t = 5381;
  for (let n = 0, r = token.length; n < r; ++n) {
    t += (t << 5) + token.charCodeAt(n);
  }
  return t & 2147483647;
}

// ==================== IMA Cookie 客户端 ====================

class ImaCookieClient {
  constructor(account) {
    this.account = account;
    this.cookieStr = [
      'PLATFORM=H5',
      'CLIENT-TYPE=256021',
      'WEB-VERSION=4.43.3',
      `IMA-GUID=${account.guid}`,
      `IMA-UID=${account.userId}`,
      `IMA-TOKEN=${account.token}`,
      `IMA-REFRESH-TOKEN=${account.refreshToken}`,
      `UID-TYPE=${account.idType}`,
      `TOKEN-TYPE=${account.tokenType}`,
    ].join('; ');
    this.bkn = calcBkn(account.token);
    this.headers = {
      'x-ima-bkn': String(this.bkn),
      'x-ima-cookie': this.cookieStr,
      'content-type': 'application/json',
      'accept': 'application/json',
      'from_browser_ima': '1',
      'extension_version': '5.5.10',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
    };
  }

  async getKnowledgeBaseList({ type, cursor, limit }) {
    const url = 'https://ima.qq.com/cgi-bin/knowledge_tab_reader/get_knowledge_base_list';
    // 参数结构来自前端逆向：{ params: [{ type, cursor, limit }] }
    const body = JSON.stringify({ params: [{ type, cursor: cursor || '', limit: limit || 50 }] });

    const resp = await fetch(url, { method: 'POST', headers: this.headers, body });
    const text = await resp.text();

    if (resp.status !== 200) {
      const err = new Error(`HTTP ${resp.status}: ${text.substring(0, 200)}`);
      err.httpStatus = resp.status;
      throw err;
    }

    let json;
    try { json = JSON.parse(text); } catch {
      throw new Error(`响应非 JSON: ${text.substring(0, 200)}`);
    }

    if (json.code !== undefined && json.code !== 0) {
      const err = new Error(`业务错误 code=${json.code}: ${json.msg || text.substring(0, 200)}`);
      err.code = json.code;
      err.msg = json.msg;
      throw err;
    }

    // 返回结构: { code, msg, results: [{ is_end, knowledge_base_list: [...], next_cursor, type }] }
    const result = json.results?.[0] || {};
    return {
      list: result.knowledge_base_list || [],
      isEnd: result.is_end === true,
      nextCursor: result.next_cursor || '',
    };
  }
}

// ==================== 分页拉全量 ====================

async function fetchAllForType(client, type) {
  const all = [];
  let cursor = '';
  const maxPages = 100;

  for (let page = 0; page < maxPages; page++) {
    const { list, isEnd, nextCursor } = await client.getKnowledgeBaseList({
      type,
      cursor,
      limit: 50,
    });
    all.push(...list);
    if (isEnd || list.length === 0 || !nextCursor) break;
    cursor = nextCursor;
  }

  return all;
}

// ==================== 主流程 ====================

async function main() {
  if (!fs.existsSync(imaDir)) {
    console.error(`IMA 实例目录不存在: ${imaDir}`);
    console.error('用 --instance <id> 或 --ima-dir <path> 指定');
    process.exit(1);
  }

  let account;
  try {
    account = decryptPreferences(imaDir);
  } catch (err) {
    console.error(`解密失败: ${err.message}`);
    process.exit(1);
  }

  const now = Math.floor(Date.now() / 1000);
  const tokenExpired = account.tokenValidTime > 0 && now > account.tokenValidTime;

  if (!jsonMode) {
    console.log(`登录用户 : ${account.nickname} (uid=${account.userId})`);
    console.log(`实例目录 : ${imaDir}`);
    console.log(`Token 有效期 : ${account.tokenValidTime > 0 ? new Date(account.tokenValidTime * 1000).toISOString() : '(未知)'}`);
    if (tokenExpired) {
      console.log(`⚠️  Token 已过期，服务端可能拒绝请求\n`);
    }
  }

  const client = new ImaCookieClient(account);

  const result = {
    userId: account.userId,
    nickname: account.nickname,
    queryTime: new Date().toISOString(),
    imaDir,
    types: {},
  };

  let grandTotal = 0;

  for (const type of TYPES_TO_QUERY) {
    try {
      const list = await fetchAllForType(client, type);
      grandTotal += list.length;

      const sorted = [...list].sort((a, b) => {
        const am = a.statistics?.member_count ?? a.member_info?.member_count ?? 0;
        const bm = b.statistics?.member_count ?? b.member_info?.member_count ?? 0;
        return bm - am;
      });

      result.types[type] = {
        label: TYPE_LABELS[type] || `type=${type}`,
        count: list.length,
        items: sorted.map(kb => ({
          id: kb.id || kb.basic_info?.knowledge_base_id || '',
          name: kb.basic_info?.name || '(未命名)',
          memberCount: kb.statistics?.member_count ?? kb.member_info?.member_count ?? 0,
          docCount: kb.statistics?.doc_count ?? kb.statistics?.knowledge_count ?? 0,
          description: kb.basic_info?.description || '',
        })),
      };
    } catch (err) {
      result.types[type] = {
        label: TYPE_LABELS[type] || `type=${type}`,
        error: err.message,
        code: err.code,
        httpStatus: err.httpStatus,
      };

      if (!jsonMode) {
        console.error(`\n❌ type=${type} (${TYPE_LABELS[type] || '?'}) 拉取失败: ${err.message}`);
        if (err.code === 41 || err.httpStatus === 401) {
          console.error('   → Token 在服务端已失效。请打开 IMA 客户端，随便问一句话触发 native token refresh，再重跑本脚本。');
        }
      }
    }
  }

  result.total = grandTotal;

  // ==================== 输出 ====================

  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log('');
  console.log('================================================');
  console.log('  IMA 知识号盘点');
  console.log('================================================');
  console.log(`  用户 ID : ${result.userId}`);
  console.log(`  昵称    : ${result.nickname}`);
  console.log(`  查询时间 : ${result.queryTime}`);
  console.log(`  查询类型 : ${TYPES_TO_QUERY.map(t => `${t}(${TYPE_LABELS[t] || '?'})`).join(', ')}`);
  console.log('================================================');
  console.log('');

  for (const type of TYPES_TO_QUERY) {
    const info = result.types[type];
    if (info.error) {
      console.log(`━━━ [${type}] ${info.label}: 拉取失败 ━━━`);
      console.log(`  错误: ${info.error}\n`);
      continue;
    }
    console.log(`━━━ [${type}] ${info.label}  共 ${info.count} 个 ━━━`);
    console.log('');

    if (info.items.length === 0) {
      console.log('  （无）\n');
      continue;
    }

    info.items.forEach((kb, i) => {
      const idx = String(i).padStart(3, ' ');
      console.log(`  [${idx}] ${kb.name}`);
      console.log(`        id        = ${kb.id}`);
      console.log(`        订阅数    = ${kb.memberCount}`);
      console.log(`        文档数    = ${kb.docCount}`);
      if (kb.description) console.log(`        描述      = ${kb.description.substring(0, 80)}`);
      console.log('');
    });
  }

  console.log('================================================');
  console.log(`  合计：${grandTotal} 个知识号`);
  console.log('================================================');
  console.log('');
  console.log('提示：把 id 填到 publisher/topics.json 的 knowledgeBases[].kbId 字段即可用于自动发文。');
}

main().catch(err => {
  console.error(`\n[错误] ${err.message}`);
  if (err.stack) console.error(err.stack);
  process.exit(1);
});
