#!/usr/bin/env node
/**
 * 网页补源（import_urls）的条目解析、分批、结果归一与写入后验证。
 * 纯逻辑 + 以 ctx 注入依赖的编排（imaApi / sleep / log），便于离线测试；鉴权与重试全部沿用 ima-client。
 *
 * 实测依据（2026-12-07，只读探针；完整规程见 ../references/enrich.md）：
 *   - import_urls 必须同时带 knowledge_base_id 与 folder_id（根目录传知识库 ID）；urls 是扁平字符串数组，每次 1-10 个
 *   - ret_code=0 只代表请求被受理。get_knowledge_list 的条目只有 { media_id, title, parent_folder_id, tags, media_type }，
 *     没有解析状态字段；内容是否真的入库，只能看 search_knowledge 能否按特征句找回该 media_id
 *   - get_media_info 的 url_info.url：文件是带签名请求头的 COS 快照；公众号文章是原链接；
 *     网页（media_type=2）是 https://ima.qq.com/wiki/?shareId=… 分享页（页面外壳，不是正文）
 */

const fs = require('fs');
const path = require('path');
const { callIma, listKnowledgeItems } = require('./ima-client.cjs');
const { decodeUtf8Strict } = require('./note-content.cjs');
const { mdCell, truncate } = require('./cli.cjs');

const IMPORT_URLS_API = 'openapi/wiki/v1/import_urls';
const MAX_URLS_PER_CALL = 10;
const ENTRY_SEP_RE = /\s+\|\s+/;

/** 条目状态。只有 indexed 才算"入库成功"；present 是已受理，但尚未（或无法）确认解析。 */
const STATUS_LABEL = {
  indexed: '已索引',
  present: '已入库，未确认索引',
  missing: '条目已消失',
  rejected: '导入被拒',
  'not-imported': '未导入',
};

const ACCESS_LABEL = {
  snapshot: '快照链接（带签名请求头）',
  original: '原链接',
  'viewer-page': 'IMA 分享页（页面外壳，不是正文）',
  'client-only': '仅 ima 客户端可打开',
  none: '无访问链接',
  unknown: '未知形式的链接',
  error: '访问链接查询失败',
};

function toError(message) {
  const e = new Error(message);
  e.code = -100;
  return e;
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 一条 = `URL` 或 `URL | 特征句`。特征句取自来源正文，用于写入后的检索验证（不要取标题里的词）。 */
function parseEntry(raw, source = '') {
  const line = String(raw ?? '').trim();
  const at = source ? `${source}：` : '';
  const sep = line.search(ENTRY_SEP_RE);
  const url = (sep === -1 ? line : line.slice(0, sep)).trim();
  const expect = (sep === -1 ? '' : line.slice(sep).replace(ENTRY_SEP_RE, '')).trim();
  if (!isHttpUrl(url)) {
    throw toError(`${at}不是合法的 http(s) 链接：${truncate(line, 80) || '(空)'}`);
  }
  return { url, expect };
}

/**
 * 汇总 --url 与 --file 的条目：同 URL 只保留一条（首个带特征句的生效）。
 * 文件格式：每行 `URL` 或 `URL | 特征句`，空行与 # 开头的行忽略；严格 UTF-8（特征句乱码会让验证静默失败）。
 */
function parseUrlEntries({ urls = [], file } = {}) {
  const raws = urls.map((value) => ({ value, source: '--url' }));
  if (file) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      throw toError(`无法读取 ${file}：${err.message}`);
    }
    let text;
    try {
      text = decodeUtf8Strict(buf);
    } catch (err) {
      throw toError(`${file} ${err.message}`);
    }
    const name = path.basename(file);
    text.split(/\r?\n/).forEach((line, i) => {
      const value = line.trim();
      if (!value || value.startsWith('#')) return;
      raws.push({ value, source: `${name} 第 ${i + 1} 行` });
    });
  }
  if (!raws.length) {
    throw toError('没有可导入的链接：用 --url <URL>（可重复）或 --file <清单文件>（每行一个）');
  }
  const entries = [];
  for (const { value, source } of raws) {
    const entry = parseEntry(value, source);
    const existing = entries.find((e) => e.url === entry.url);
    if (existing) {
      if (!existing.expect && entry.expect) existing.expect = entry.expect;
      continue;
    }
    entries.push(entry);
  }
  return entries;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * 归一 import_urls 的 results，顺序与传入的 urls 一致。
 * 文档形状是 map<url, { url, ret_code, media_id }>；兼容数组形状与 code 键。缺结果或 ret_code≠0 都不算导入成功。
 */
function parseImportResults(data, urls) {
  const raw = data && data.results;
  const rows = [];
  if (Array.isArray(raw)) {
    for (const row of raw) rows.push({ key: row && row.url, row });
  } else if (raw && typeof raw === 'object') {
    for (const [key, row] of Object.entries(raw)) rows.push({ key, row });
  }
  const byUrl = new Map();
  for (const { key, row } of rows) {
    if (!row || typeof row !== 'object') continue;
    const ret = row.ret_code === undefined ? row.code : row.ret_code;
    byUrl.set(row.url || key, {
      ret_code: ret === undefined || ret === null ? null : Number(ret),
      media_id: row.media_id || '',
    });
  }
  return urls.map((url) => {
    const r = byUrl.get(url);
    if (!r) return { url, ret_code: null, media_id: '', status: 'error', detail: 'import_urls 的返回里没有这条链接的结果' };
    const accepted = Boolean(r.media_id) && (r.ret_code === null || r.ret_code === 0);
    return accepted
      ? { url, ret_code: r.ret_code, media_id: r.media_id, status: 'pending' }
      : { url, ret_code: r.ret_code, media_id: '', status: 'rejected' };
  });
}

/** get_media_info 的 url_info 归类（2026-12-07 实测，见文件头）。 */
function classifyAccessUrl(urlInfo) {
  const url = urlInfo && urlInfo.url;
  if (!url) return { kind: 'none' };
  let u;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'unknown' };
  }
  if (u.protocol === 'chrome:') return { kind: 'client-only', host: u.host };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { kind: 'unknown', host: u.host };
  if (/(^|\.)myqcloud\.com$/i.test(u.host)) return { kind: 'snapshot', host: u.host };
  if (u.host === 'ima.qq.com') return { kind: 'viewer-page', host: u.host };
  return { kind: 'original', host: u.host };
}

/** 分批调用 import_urls。某一批整体失败（频控重试用尽、无权限、网络错误等）即停止，后面的条目保持 not-imported。 */
async function runImport(ctx, plan, { log = () => {} } = {}) {
  const results = plan.entries.map((e) => ({ url: e.url, expect: e.expect, media_id: '', status: 'not-imported', ret_code: null }));
  const batches = chunk(results, MAX_URLS_PER_CALL);
  let importError = '';
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i];
    const urls = batch.map((r) => r.url);
    let data;
    try {
      data = await callIma(ctx, IMPORT_URLS_API, {
        knowledge_base_id: plan.knowledge_base.id,
        folder_id: plan.folder.id,
        urls,
      });
    } catch (err) {
      importError = err.msg || err.message || 'import_urls 调用失败';
      log(`第 ${i + 1}/${batches.length} 批导入失败：${importError}`, 'error');
      break;
    }
    const parsed = parseImportResults(data, urls);
    parsed.forEach((p, j) => Object.assign(batch[j], p));
    const accepted = parsed.filter((p) => p.status === 'pending').length;
    log(`第 ${i + 1}/${batches.length} 批：${accepted}/${urls.length} 条已受理`, 'info');
  }
  return { results, importError };
}

async function fetchAccess(ctx, mediaId) {
  try {
    const data = await callIma(ctx, 'openapi/wiki/v1/get_media_info', { media_id: mediaId });
    return classifyAccessUrl(data && data.url_info);
  } catch (err) {
    return { kind: 'error', detail: err.msg || err.message };
  }
}

/** 特征句检索：命中返回名次（从 1 开始），未命中返回 null。search_knowledge 的范围是整个知识库，靠 media_id 认人。 */
async function searchRank(ctx, kbId, mediaId, expect) {
  const data = await callIma(ctx, 'openapi/wiki/v1/search_knowledge', { query: expect, knowledge_base_id: kbId });
  const list = Array.isArray(data.info_list) ? data.info_list : [];
  const index = list.findIndex((it) => it && it.media_id === mediaId);
  return index === -1 ? null : index + 1;
}

/**
 * 写入后验证。每个条目：还在目标文件夹的列表里 + 取访问链接 + （有特征句时）检索命中。
 * @param {object} p
 * @param {Array}  p.results   runImport 的结果；只处理 status === 'pending' 的条目，就地更新
 * @param {number} [p.wait]    最多等多少秒让 IMA 完成解析（默认 0：只查一次）。等待期间只重试检索，
 *                            列表复查放在最后一轮，避免把"还在解析"误判成"条目已消失"
 */
async function verifyImport(ctx, { kbId, folderId, results, wait = 0, interval = 15, sleep, log = () => {}, now = Date.now }) {
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const pending = () => results.filter((r) => r.status === 'pending');
  const deadline = now() + wait * 1000;
  let round = 0;
  for (;;) {
    const left = pending();
    if (!left.length) break;
    round += 1;
    const last = now() >= deadline;
    if (wait <= 0 || last) {
      const listed = await listKnowledgeItems(ctx, kbId, folderId === kbId ? undefined : folderId);
      const present = new Set(listed.files.map((f) => f.media_id));
      for (const item of left) {
        if (!present.has(item.media_id)) item.status = 'missing';
      }
    }
    for (const item of pending()) {
      if (!item.access) item.access = await fetchAccess(ctx, item.media_id);
      if (!item.expect) continue;
      item.search_rounds = (item.search_rounds || 0) + 1;
      try {
        item.search_rank = await searchRank(ctx, kbId, item.media_id, item.expect);
      } catch (err) {
        item.search_rank = null;
        item.search_error = err.msg || err.message;
      }
      if (item.search_rank) item.status = 'indexed';
    }
    log(`第 ${round} 轮验证：${results.filter((r) => r.status === 'indexed').length} 条已确认索引`, 'debug');
    if (!pending().length || last) break;
    await pause(Math.max(0, Math.min(interval * 1000, deadline - now())));
  }
  for (const r of results) {
    if (r.status === 'pending') r.status = 'present';
  }
  return results;
}

function summarizeImport(results) {
  const s = { total: results.length, indexed: 0, present: 0, missing: 0, rejected: 0, 'not-imported': 0 };
  for (const r of results) s[r.status] = (s[r.status] || 0) + 1;
  return s;
}

/** verified：全部已索引；failed：有被拒/消失/未导入；unverified：其余（已受理但未确认）。 */
function landingOf(results) {
  if (results.length && results.every((r) => r.status === 'indexed')) return 'verified';
  return results.some((r) => ['rejected', 'missing', 'not-imported', 'error'].includes(r.status)) ? 'failed' : 'unverified';
}

function nextAction(results, importError) {
  const has = (status) => results.some((r) => r.status === status);
  const tips = [];
  if (importError) tips.push('import_urls 调用中断，未导入的条目修正原因后重跑（只传这些链接）');
  if (has('rejected') || has('error')) tips.push('被拒的链接换一个来源，不要用同一链接重试');
  if (has('missing')) tips.push('已消失的条目是被 IMA 回收的失败抓取，换来源重新导入');
  if (has('not-imported')) tips.push('仍有未导入的条目');
  if (has('present')) tips.push('尚不能报告入库成功：稍后用 --reverify <报告文件> 复查（没有特征句的条目无法复查）');
  if (!tips.length) tips.push('全部条目已确认索引，可以报告入库成功');
  return tips.join('；');
}

function buildReport({ plan, results, importError = '', wait = 0, interval = 15 }) {
  return {
    generated_at: new Date().toISOString(),
    knowledge_base: plan.knowledge_base,
    folder: plan.folder,
    options: { wait, interval },
    import_error: importError || null,
    results,
    summary: summarizeImport(results),
    landing: landingOf(results),
    next: nextAction(results, importError),
  };
}

function describeRow(r) {
  const parts = [];
  if (r.status === 'rejected') parts.push(`ret_code=${r.ret_code === null || r.ret_code === undefined ? '(无)' : r.ret_code}`);
  if (r.detail) parts.push(r.detail);
  if (r.access) parts.push(ACCESS_LABEL[r.access.kind] || r.access.kind);
  if (r.access && r.access.detail) parts.push(r.access.detail);
  if (r.search_rank) parts.push(`按特征句检索命中第 ${r.search_rank} 位`);
  else if (r.expect) parts.push(`按特征句检索 ${r.search_rounds || 0} 次未命中${r.search_error ? `（${r.search_error}）` : ''}`);
  else if (r.status === 'present' || r.status === 'indexed') parts.push('未提供特征句');
  return parts.filter(Boolean).join('；');
}

/** 面向人的报告：只列链接与状态，不展示 media_id 等内部 ID。 */
function renderImportMarkdown(report) {
  const s = report.summary;
  const lines = ['# 网页补源报告', ''];
  lines.push(`- 生成时间：${report.generated_at}`);
  lines.push(`- 知识库：${report.knowledge_base.name || report.knowledge_base.id}`);
  lines.push(`- 文件夹：${report.folder.name || (report.folder.id === report.knowledge_base.id ? '根目录' : report.folder.id)}`);
  lines.push(
    `- 结果：共 ${s.total} 条：已索引 ${s.indexed}、已入库未确认索引 ${s.present}、导入被拒 ${s.rejected}、条目消失 ${s.missing}、未导入 ${s['not-imported']}`,
  );
  if (report.import_error) lines.push(`- 导入中断：${report.import_error}`);
  lines.push('');
  lines.push('| 链接 | 状态 | 说明 |');
  lines.push('| --- | --- | --- |');
  for (const r of report.results) {
    lines.push(`| ${mdCell(r.url)} | ${STATUS_LABEL[r.status] || r.status} | ${mdCell(describeRow(r))} |`);
  }
  lines.push('');
  lines.push(`- 下一步：${report.next}`);
  lines.push('');
  lines.push('> 只有「已索引」（条目仍在列表中，且按特征句能检索到）才算入库成功。被拒或消失的条目请换来源，不要用同一链接重试；条目无法通过接口删除。');
  return lines.join('\n');
}

module.exports = {
  IMPORT_URLS_API,
  MAX_URLS_PER_CALL,
  STATUS_LABEL,
  parseEntry,
  parseUrlEntries,
  chunk,
  parseImportResults,
  classifyAccessUrl,
  runImport,
  verifyImport,
  summarizeImport,
  landingOf,
  nextAction,
  buildReport,
  renderImportMarkdown,
};
