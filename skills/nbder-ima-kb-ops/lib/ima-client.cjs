#!/usr/bin/env node
/**
 * nbder-ima-kb-ops 共享客户端：定位 nbder-ima-skill 的 ima_api.cjs，封装调用与游标分页。
 *
 * 本文件不实现鉴权。凭证、多 profile、--debug 全部复用 nbder-ima-skill（基于官方二次开发，可独立安装）。
 * 旧目录名 ima-skill 仅作为过渡期回退保留；新安装一律用 nbder-ima-skill。
 * 所有函数都通过 ctx 注入依赖（imaApi / sleep / log），便于离线测试。
 *
 * 响应形状以 2026-12 实测为准（官方 1.1.10 文档有三处滞后，nbder fork 已补）：
 *   - knowledge_base_id 现为 `ima_kb_XXXXXXXX`；旧的 base64 式 ID 返回 code=220004
 *   - search_knowledge_base 条目是 { kb_id, kb_name, content_count, member_count, ... }，不是 { id, name }
 *   - get_knowledge_list 里文件夹没有 folder_id 键，而是 media_type=99、media_id=folder_xxx；
 *     根目录条目的 parent_folder_id 等于知识库 ID
 * 两种形状都兼容，文档形状变回旧样也不会坏。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ERR_PROGRAMMATIC = -100;
const ERR_UPDATE_AVAILABLE = -200;
const STALE_KB_ID_CODE = 220004;             // knowledge_base_id 失效 / 旧格式
const RATE_LIMITED_CODE = 110021;            // 请求频控
const RETRYABLE_BACKEND_CODES = new Set([110010]); // 下游网络错误
const MAX_PAGES = 10000;
const PAGE_LIMIT_KB_LIST = 20;   // search_knowledge_base limit 1-20
const PAGE_LIMIT_ITEMS = 50;     // get_knowledge_list limit 1-50
const KB_INFO_BATCH = 20;        // get_knowledge_base ids 1-20
const FOLDER_MEDIA_TYPE = 99;

const HOME_SKILL_DIRS = [
  '.jcode/skills/nbder-ima-skill', '.jcode/skills/ima-skill',
  '.claude/skills/nbder-ima-skill', '.claude/skills/ima-skill',
  '.trae-cn/skills/nbder-ima-skill', '.trae-cn/skills/ima-skill',
  '.codex/skills/nbder-ima-skill', '.codex/skills/ima-skill',
  '.config/opencode/skills/nbder-ima-skill', '.config/opencode/skills/ima-skill',
];

class ImaApiError extends Error {
  constructor(message, { code = ERR_PROGRAMMATIC, apiPath = '', data } = {}) {
    super(message);
    this.name = 'ImaApiError';
    this.code = code;
    this.msg = message;
    this.apiPath = apiPath;
    if (data !== undefined) this.data = data;
  }
}

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 当前接口接受的知识库 ID 形状（宽松匹配，真正以服务端 220004 为准）。 */
function looksLikeCurrentKbId(id) {
  return /^ima_kb_[A-Za-z0-9]+$/.test(String(id || ''));
}

function candidateImaApiPaths(options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const cwd = options.cwd || process.cwd();
  const skillRoot = options.skillRoot || path.join(__dirname, '..', '..');
  const candidates = [];
  if (env.IMA_API_SCRIPT) candidates.push(env.IMA_API_SCRIPT);
  if (env.IMA_SKILL_DIR) candidates.push(path.join(env.IMA_SKILL_DIR, 'ima_api.cjs'));
  for (const dir of HOME_SKILL_DIRS) candidates.push(path.join(home, dir, 'ima_api.cjs'));
  candidates.push(path.join(skillRoot, 'nbder-ima-skill', 'ima_api.cjs'));
  candidates.push(path.join(skillRoot, 'ima-skill', 'ima_api.cjs')); // 过渡兼容
  candidates.push(path.join(cwd, 'skills', 'nbder-ima-skill', 'ima_api.cjs'));
  candidates.push(path.join(cwd, 'skills', 'ima-skill', 'ima_api.cjs')); // 过渡兼容
  candidates.push(path.join(cwd, 'ima_api.cjs'));
  return [...new Set(candidates)];
}

function resolveImaApiPath(options = {}) {
  const candidates = candidateImaApiPaths(options);
  const found = candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new ImaApiError(
      '未找到 nbder-ima-skill 的 ima_api.cjs。只需安装 nbder-ima-skill（无需另装官方 ima-skill），或设置 IMA_SKILL_DIR / IMA_API_SCRIPT 指向它。\n已尝试：\n  ' +
        candidates.join('\n  '),
    );
  }
  return found;
}

function loadImaApi(options = {}) {
  const scriptPath = resolveImaApiPath(options);
  const mod = require(scriptPath);
  if (typeof mod.imaApi !== 'function') {
    throw new ImaApiError(`${scriptPath} 未导出 imaApi()，需要 nbder-ima-skill 1.1.x`);
  }
  return { imaApi: mod.imaApi, scriptPath };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNetworkError(err) {
  return /fetch|network|ECONN|ETIMEDOUT|ENOTFOUND|socket|aborted/i.test(String((err && (err.msg || err.message)) || ''));
}

/** 组装所有脚本共用的 ctx。 */
function makeCtx({ imaApi, profile, debug, log = () => {} }) {
  return {
    imaApi,
    profile,
    debug,
    log,
    onRetry: ({ apiPath, attempt, reason, delay }) =>
      log(`重试 ${apiPath}（第 ${attempt} 次${delay ? `，${delay}ms 后` : ''}）：${reason}`, 'warn'),
  };
}

/**
 * 调用 IMA OpenAPI 并返回 data 部分。
 * - -200（skill 有新版本）：ima_api.cjs 在发送原请求前抛出，当日更新检查已记为完成，重试一次即可放行
 * - 110021 请求频控 / 110010 下游网络错误：指数退避重试
 * - 其它 code≠0 / 程序错误：抛 ImaApiError（msg 可直接展示给用户）
 */
async function callIma(ctx, apiPath, body) {
  const {
    imaApi, profile, debug, maxAttempts = 3, sleep = defaultSleep, onRetry = () => {}, log = () => {},
  } = ctx;
  if (typeof imaApi !== 'function') throw new ImaApiError('ctx.imaApi 缺失');
  const options = { debug: !!debug };
  if (profile) options.profile = profile;

  let attempt = 0;
  let updateWarned = false;
  for (;;) {
    attempt += 1;
    let text;
    try {
      text = await imaApi(apiPath, body, options);
    } catch (err) {
      const code = typeof err.code === 'number' ? err.code : ERR_PROGRAMMATIC;
      if (code === ERR_UPDATE_AVAILABLE && !updateWarned) {
        updateWarned = true;
        log(`[update] ${err.msg || 'nbder-ima-skill 有新版本，原请求未发送，正在重试'}`, 'warn');
        continue;
      }
      if (attempt < maxAttempts && code === ERR_PROGRAMMATIC && isNetworkError(err)) {
        onRetry({ apiPath, attempt, reason: err.msg || err.message });
        await sleep(1000 * attempt);
        continue;
      }
      throw new ImaApiError(err.msg || err.message || 'IMA API 调用失败', { code, apiPath });
    }

    let resp;
    try {
      resp = JSON.parse(text || '{}');
    } catch {
      throw new ImaApiError('IMA API 返回了无法解析的响应', { apiPath });
    }
    if (resp.code === 0) return resp.data || {};

    const retryable = resp.code === RATE_LIMITED_CODE || RETRYABLE_BACKEND_CODES.has(resp.code);
    if (retryable && attempt < maxAttempts) {
      const delay = resp.code === RATE_LIMITED_CODE ? 1000 * 2 ** (attempt - 1) : 500;
      onRetry({ apiPath, attempt, delay, reason: `code=${resp.code} ${resp.msg || ''}`.trim() });
      await sleep(delay);
      continue;
    }
    throw new ImaApiError(resp.msg || `IMA API 请求失败（code=${resp.code}）`, {
      code: resp.code, apiPath, data: resp.data,
    });
  }
}

/** 通用游标分页：buildBody(cursor) → data[listKey][]，直到 is_end=true。 */
async function paginate(ctx, apiPath, buildBody, { listKey, maxPages = MAX_PAGES, onPage } = {}) {
  let cursor = '';
  const seen = new Set();
  const items = [];
  let pages = 0;
  for (;;) {
    const data = await callIma(ctx, apiPath, buildBody(cursor));
    pages += 1;
    const list = Array.isArray(data[listKey]) ? data[listKey] : [];
    for (const item of list) items.push(item);
    if (onPage) onPage({ page: pages, items: list, data });
    if (data.is_end) return { items, pages, last: data };
    const next = data.next_cursor;
    if (!next) throw new ImaApiError('分页响应缺少 next_cursor', { apiPath });
    if (seen.has(next)) throw new ImaApiError('分页游标重复，已终止以避免无限循环', { apiPath });
    seen.add(next);
    if (pages >= maxPages) throw new ImaApiError(`分页超过安全上限（${maxPages} 页）`, { apiPath });
    cursor = next;
  }
}

/** 单条知识库搜索结果 → 统一字段（兼容 kb_id/kb_name 与 id/name 两种形状）。 */
function normalizeKbSummary(it) {
  if (!it) return null;
  const id = it.kb_id || it.id || it.knowledge_base_id || '';
  if (!id) return null;
  return {
    id,
    name: it.kb_name || it.name || '',
    cover_url: it.cover_url || '',
    description: it.description || '',
    content_count: toInt(it.content_count),
    member_count: toInt(it.member_count),
    role_type: it.role_type || '',
    base_type: it.base_type || '',
  };
}

/** 列出知识库（query 传空字符串 = 全部）。 */
async function listKnowledgeBases(ctx, { query = '' } = {}) {
  const { items } = await paginate(
    ctx,
    'openapi/wiki/v1/search_knowledge_base',
    (cursor) => ({ query, cursor, limit: PAGE_LIMIT_KB_LIST }),
    { listKey: 'info_list' },
  );
  return items.map(normalizeKbSummary).filter(Boolean);
}

/** 批量获取知识库详情（description / recommended_questions），每批 20 个。 */
async function getKnowledgeBaseInfo(ctx, ids) {
  const infos = {};
  for (let i = 0; i < ids.length; i += KB_INFO_BATCH) {
    const data = await callIma(ctx, 'openapi/wiki/v1/get_knowledge_base', { ids: ids.slice(i, i + KB_INFO_BATCH) });
    const map = data.infos || {};
    for (const [key, raw] of Object.entries(map)) {
      const id = raw.kb_id || raw.id || key;
      infos[id] = {
        id,
        name: raw.kb_name || raw.name || '',
        cover_url: raw.cover_url || '',
        description: raw.description || '',
        recommended_questions: Array.isArray(raw.recommended_questions) ? raw.recommended_questions : [],
      };
    }
  }
  return infos;
}

function isFolderItem(it) {
  if (!it) return false;
  if (Number(it.media_type) === FOLDER_MEDIA_TYPE) return true;
  return Boolean(it.folder_id && !it.media_id); // 文档形状兜底
}

/**
 * 列出某知识库（或某文件夹）下的条目，拆成文件与文件夹。
 * 根目录时省略 folder_id。文件夹以 media_id 作为 folder_id 再深入。
 */
async function listKnowledgeItems(ctx, knowledgeBaseId, folderId) {
  const { items, pages, last } = await paginate(
    ctx,
    'openapi/wiki/v1/get_knowledge_list',
    (cursor) => ({
      knowledge_base_id: knowledgeBaseId,
      cursor,
      limit: PAGE_LIMIT_ITEMS,
      ...(folderId ? { folder_id: folderId } : {}),
    }),
    { listKey: 'knowledge_list' },
  );
  const files = [];
  const folders = [];
  for (const it of items) {
    if (isFolderItem(it)) folders.push({ folder_id: it.media_id || it.folder_id, name: it.title || it.name, raw: it });
    else files.push(it);
  }
  return {
    files,
    folders,
    pages,
    currentPath: Array.isArray(last.current_path) ? last.current_path : [],
  };
}

/**
 * 把用户给的 id / 名称解析成知识库列表。名称走 search_knowledge_base 后做精确匹配，
 * 匹配不到时把候选写进 errors 返回，由调用方决定是报错还是列出。
 */
async function resolveKnowledgeBases(ctx, { ids = [], names = [] } = {}) {
  const matched = [];
  const errors = [];
  const seen = new Set();
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      matched.push({ id, name: '' });
    }
  }
  for (const name of names) {
    const wanted = String(name).trim().toLowerCase();
    const found = await listKnowledgeBases(ctx, { query: name });
    const exact = found.filter((kb) => (kb.name || '').trim().toLowerCase() === wanted);
    for (const kb of exact) {
      if (!seen.has(kb.id)) {
        seen.add(kb.id);
        matched.push(kb);
      }
    }
    if (exact.length === 0) {
      const candidates = found.slice(0, 5).map((kb) => kb.name).filter(Boolean);
      errors.push(
        candidates.length
          ? `未找到名为「${name}」的知识库。相近的有：${candidates.join('、')}`
          : `未找到名为「${name}」的知识库`,
      );
    }
  }
  return { matched, errors };
}

/** 写操作前校验知识库 ID 可用：返回详情；旧格式（220004）给出可操作的提示。 */
async function assertKnowledgeBaseUsable(ctx, kbId, { knownName = '' } = {}) {
  let infos;
  try {
    infos = await getKnowledgeBaseInfo(ctx, [kbId]);
  } catch (err) {
    if (err.code === STALE_KB_ID_CODE || !looksLikeCurrentKbId(kbId)) {
      const hint = knownName
        ? `请改用 --kb-name "${knownName}" 自动解析新 ID`
        : '请用 --kb-name <知识库名称>，或通过 nbder-ima-skill 的 search_knowledge_base 重新获取';
      throw new ImaApiError(`知识库 ID「${kbId}」已失效或为旧格式（当前格式形如 ima_kb_XXXXXXXX）。${hint}`, {
        code: STALE_KB_ID_CODE, apiPath: err.apiPath,
      });
    }
    throw err;
  }
  const info = infos[kbId];
  if (!info) {
    throw new ImaApiError(`知识库 ID「${kbId}」不存在或无权限访问`, { code: STALE_KB_ID_CODE });
  }
  return info;
}

/**
 * 按 ID 取知识库在 search_knowledge_base 里的条目（带 role_type，写操作前用来确认角色）。
 * 2026-12-04 实测该接口接受 knowledge_base_id；查不到时返回 null。
 */
async function findKnowledgeBaseById(ctx, id) {
  const data = await callIma(ctx, 'openapi/wiki/v1/search_knowledge_base', {
    query: '', cursor: '', limit: PAGE_LIMIT_KB_LIST, knowledge_base_id: id,
  });
  const list = (Array.isArray(data.info_list) ? data.info_list : []).map(normalizeKbSummary).filter(Boolean);
  return list.find((kb) => kb.id === id) || (list.length === 1 ? list[0] : null);
}

module.exports = {
  ImaApiError,
  ERR_PROGRAMMATIC,
  ERR_UPDATE_AVAILABLE,
  STALE_KB_ID_CODE,
  FOLDER_MEDIA_TYPE,
  PAGE_LIMIT_KB_LIST,
  PAGE_LIMIT_ITEMS,
  candidateImaApiPaths,
  resolveImaApiPath,
  loadImaApi,
  makeCtx,
  callIma,
  paginate,
  normalizeKbSummary,
  isFolderItem,
  looksLikeCurrentKbId,
  listKnowledgeBases,
  getKnowledgeBaseInfo,
  listKnowledgeItems,
  resolveKnowledgeBases,
  assertKnowledgeBaseUsable,
  findKnowledgeBaseById,
};
