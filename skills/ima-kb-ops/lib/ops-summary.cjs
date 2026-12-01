#!/usr/bin/env node
/**
 * nbder-ima-publisher 运营数据读取与摘要计算（纯函数，除 readJson 外无 I/O）。
 *
 * 数据来源：
 *   - publisher/topics.json（schemaVersion 2：creators[] → knowledgeBases[] → sections[] → topics[]）
 *   - publisher/publisher-state.json（{ schemaVersion: 2, byKb: { <kbId>: { last_index, last_date, published[] } } }）
 */

const fs = require('fs');
const path = require('path');
const { isValidDate, diffDays, addDays, mdCell, truncate } = require('./cli.cjs');

/** publisher 目录定位：环境变量 > 仓库内同级技能 > cwd 下的 nbder-ima-publisher。 */
function defaultPublisherDir(options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd || process.cwd();
  const skillRoot = options.skillRoot || path.join(__dirname, '..', '..');
  const candidates = [];
  if (env.IMA_PUBLISHER_DIR) candidates.push(env.IMA_PUBLISHER_DIR);
  candidates.push(path.join(skillRoot, 'nbder-ima-publisher'));
  candidates.push(path.join(cwd, 'skills', 'nbder-ima-publisher'));
  candidates.push(path.join(cwd, 'nbder-ima-publisher'));
  candidates.push(cwd);
  return candidates.find((dir) => {
    try {
      return fs.statSync(path.join(dir, 'publisher', 'topics.json')).isFile();
    } catch {
      return false;
    }
  }) || null;
}

function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const e = new Error(`无法读取 ${file}：${err.message}`);
    e.code = -100;
    throw e;
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    const e = new Error(`${file} 不是合法 JSON`);
    e.code = -100;
    throw e;
  }
}

/** 解析 topics.json（v2），每个知识库一个条目，topics 为拍平后的 { category, title }。 */
function parsePublisherTopics(data, source = '') {
  if (!data || !Array.isArray(data.creators)) {
    const e = new Error(`${source || 'topics.json'} 不是 schemaVersion 2 结构（缺少 creators[]），本工具只支持 v2 选题池`);
    e.code = -100;
    throw e;
  }
  const kbs = [];
  for (const creator of data.creators) {
    for (const kb of creator.knowledgeBases || []) {
      const sections = [];
      const topics = [];
      for (const section of kb.sections || []) {
        const list = Array.isArray(section.topics) ? section.topics : [];
        sections.push({ name: section.name || '', topics: list.length });
        for (const t of list) topics.push({ category: section.name || '', title: (t && t.title) || '' });
      }
      kbs.push({
        creatorName: creator.name || '',
        instance: creator.instance || '',
        kbId: kb.kbId,
        kbName: kb.kbName || '',
        publishMode: kb.publishMode || '',
        sections,
        topics,
      });
    }
  }
  return { schemaVersion: data.schemaVersion, kbs };
}

function countBy(list, keyFn) {
  const out = {};
  for (const item of list) {
    const k = keyFn(item) || '（未分类）';
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/**
 * 计算运营摘要。
 * @param {object} p
 * @param {object} p.state       publisher-state.json 内容
 * @param {object} p.topics      parsePublisherTopics() 的结果
 * @param {string} p.today       YYYY-MM-DD（UTC）
 * @param {number} [p.days=7]    统计窗口（天）
 * @param {number} [p.staleDays=2] 超过多少天没发文算停更
 * @param {object} [p.liveCounts] { <kbId>: { content_count?, member_count?, estimatedTotal?, source } }
 * @param {object} [p.extraAnomalies] { <kbId>: [anomaly] } 由调用方（需联网才能判定）追加的异常，如 stale-kb-id
 * @param {(file:string)=>boolean} [p.fileExists] 用于检查 article_file 是否还在
 */
function computeSummary({ state, topics, today, days = 7, staleDays = 2, liveCounts = {}, extraAnomalies = {}, fileExists }) {
  const byKb = (state && state.byKb) || {};
  const topicsById = new Map((topics.kbs || []).map((kb) => [kb.kbId, kb]));
  const kbIds = [...new Set([...topicsById.keys(), ...Object.keys(byKb)])];
  const windowStart = addDays(today, -(days - 1));
  const inWindow = (date) => isValidDate(date) && date >= windowStart && date <= today;

  const knowledgeBases = [];
  const actions = [];
  const totals = { knowledge_bases: 0, published: 0, in_window: 0, active_in_window: 0, health: { ok: 0, stale: 0, never: 0 } };

  for (const kbId of kbIds) {
    const meta = topicsById.get(kbId) || null;
    const st = byKb[kbId] || { last_index: -1, last_date: '', published: [] };
    const publishedAll = (Array.isArray(st.published) ? st.published : []).filter((p) => p && isValidDate(p.date));
    const publishedWin = publishedAll.filter((p) => inWindow(p.date));
    const lastDate = isValidDate(st.last_date) && st.last_date >= (publishedAll.length ? publishedAll[publishedAll.length - 1].date : '')
      ? st.last_date
      : (publishedAll.length ? publishedAll[publishedAll.length - 1].date : '');
    const gapDays = lastDate ? diffDays(lastDate, today) : null;
    const pool = meta ? meta.topics.length : 0;
    const rounds = pool ? Math.floor(publishedAll.length / pool) : null;
    const nextIndex = pool ? (Number(st.last_index) + 1) % pool : null;
    const nextTopic = pool && nextIndex !== null ? meta.topics[nextIndex] : null;
    const progressPct = pool ? Math.min(100, Math.round(((Number(st.last_index) + 1) / pool) * 100)) : null;
    const perDay = countBy(publishedAll, (p) => p.date);
    const multiDays = Object.entries(perDay).filter(([, n]) => n > 1).map(([d]) => d).sort();
    const missingFiles = typeof fileExists === 'function'
      ? publishedAll.filter((p) => p.article_file && !fileExists(p.article_file)).length
      : 0;

    const anomalies = [];
    if (publishedAll.length === 0) {
      anomalies.push({ rule: 'never-published', severity: 'high', message: '从未发布过' });
    } else if (gapDays !== null && gapDays > staleDays) {
      anomalies.push({ rule: 'stale', severity: 'high', message: `已 ${gapDays} 天未发文（最近 ${lastDate}）` });
    }
    if (!meta) {
      anomalies.push({ rule: 'orphan-state', severity: 'medium', message: '状态文件里有它，但 topics.json 里没有（已弃用？）' });
    }
    if (rounds !== null && rounds >= 2) {
      anomalies.push({ rule: 'pool-recycled', severity: 'low', message: `选题池 ${pool} 题已轮转 ${rounds} 轮，内容开始重复，建议补充选题` });
    }
    if (multiDays.length) {
      anomalies.push({ rule: 'multi-per-day', severity: 'low', message: `${multiDays.length} 天发文超过 1 篇（最近 ${multiDays[multiDays.length - 1]}）` });
    }
    if (missingFiles) {
      anomalies.push({ rule: 'missing-article-file', severity: 'low', message: `${missingFiles} 篇已发文章的本地副本不存在` });
    }
    const live = liveCounts[kbId] || null;
    // 优先用 search_knowledge_base 的 content_count（权威值）；没有时退回根目录估算
    const total = live && (typeof live.content_count === 'number' ? live.content_count
      : typeof live.estimatedTotal === 'number' ? live.estimatedTotal : null);
    const untracked = total === null ? null : Math.max(0, total - publishedAll.length);
    if (extraAnomalies[kbId]) anomalies.unshift(...extraAnomalies[kbId]);
    const freshKbId = (anomalies.find((a) => a.rule === 'stale-kb-id' && a.fresh_id) || {}).fresh_id || null;

    const health = publishedAll.length === 0 ? 'never' : (gapDays !== null && gapDays > staleDays ? 'stale' : 'ok');
    totals.health[health] += 1;
    totals.published += publishedAll.length;
    totals.in_window += publishedWin.length;
    if (publishedWin.length) totals.active_in_window += 1;

    const name = (meta && meta.kbName) || (publishedAll.length ? publishedAll[publishedAll.length - 1].kb_name : '') || kbId;
    knowledgeBases.push({
      kbId,
      name,
      health,
      pool,
      sections: meta ? meta.sections.length : 0,
      rounds,
      next_index: nextIndex,
      next_topic: nextTopic ? nextTopic.title : null,
      progress_pct: progressPct,
      published_total: publishedAll.length,
      published_in_window: publishedWin.length,
      active_days_in_window: new Set(publishedWin.map((p) => p.date)).size,
      first_date: publishedAll.length ? publishedAll[0].date : null,
      last_date: lastDate || null,
      gap_days: gapDays,
      by_category: countBy(publishedAll, (p) => p.category),
      by_category_window: countBy(publishedWin, (p) => p.category),
      recent: publishedAll.slice(-3).map((p) => ({ date: p.date, title: p.title, category: p.category })),
      live,
      untracked,
      fresh_kb_id: freshKbId,
      anomalies,
    });
  }

  totals.knowledge_bases = knowledgeBases.length;

  // 建议动作：按严重度排序，可直接复制执行
  const severityRank = { high: 0, medium: 1, low: 2, info: 3 };
  // 同严重度内：会让发文直接失败的配置问题排最前
  const ruleRank = { 'stale-kb-id': 0, stale: 1, 'never-published': 1, 'orphan-state': 2 };
  const flat = [];
  for (const kb of knowledgeBases) {
    for (const a of kb.anomalies) flat.push({ kb, ...a });
    if (kb.untracked && kb.untracked > 0) {
      flat.push({ kb, rule: 'untracked-items', severity: 'info', message: `约 ${kb.untracked} 个条目不是本工具发布的（手动/其它来源）` });
    }
  }
  flat.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]
    || (ruleRank[a.rule] ?? 3) - (ruleRank[b.rule] ?? 3)
    || a.kb.name.localeCompare(b.kb.name));
  for (const f of flat) {
    // kbId 失效时，恢复发文要先把 topics.json 改成新 ID，再用新 ID 执行
    const cmd = `node scripts/publish.cjs --kb ${f.kb.fresh_kb_id || f.kb.kbId}`;
    const fixFirst = f.kb.fresh_kb_id ? '（先把 topics.json 的 kbId 改为上面的新 ID）' : '';
    if (f.rule === 'stale-kb-id') {
      actions.push(`【${f.kb.name}】${f.message}`);
    } else if (f.rule === 'stale' || f.rule === 'never-published') {
      actions.push(`【${f.kb.name}】${f.message} → ${fixFirst}在 nbder-ima-publisher 目录执行 \`${cmd}\`${f.kb.next_topic ? `（下一篇选题：《${truncate(f.kb.next_topic, 40)}》）` : ''}`);
    } else if (f.rule === 'pool-recycled') {
      actions.push(`【${f.kb.name}】${f.message}`);
    } else if (f.rule === 'orphan-state') {
      actions.push(`【${f.kb.name}】${f.message}；若已弃用可执行 \`${cmd.replace('--kb ' + f.kb.kbId, '--reset --kb ' + f.kb.kbId)}\` 清理状态`);
    } else if (f.rule === 'multi-per-day') {
      actions.push(`【${f.kb.name}】${f.message}；如非刻意（--index）请检查调度器是否重复触发`);
    } else if (f.rule === 'missing-article-file') {
      actions.push(`【${f.kb.name}】${f.message}`);
    } else if (f.rule === 'untracked-items') {
      actions.push(`【${f.kb.name}】${f.message}`);
    }
  }
  if (!actions.length) actions.push('各知识库发文节奏正常，无需处理。');

  return { generated_for: today, window: { days, from: windowStart, to: today, stale_days: staleDays }, totals, knowledge_bases: knowledgeBases, actions };
}

const HEALTH_LABEL = { ok: '正常', stale: '停更', never: '未开始' };

function renderSummaryMarkdown(summary, { live = true } = {}) {
  const t = summary.totals;
  const lines = [];
  lines.push(`# 知识号运营摘要（${summary.window.from} ~ ${summary.window.to}，${summary.window.days} 天）`);
  lines.push('');
  lines.push(`${t.knowledge_bases} 个知识库 · 累计发布 ${t.published} 篇 · 窗口内 ${t.in_window} 篇（${t.active_in_window} 个库有更新）· 正常 ${t.health.ok} / 停更 ${t.health.stale} / 未开始 ${t.health.never}`);
  lines.push('');
  lines.push('| 知识库 | 状态 | 选题池 | 本轮进度 | 累计 | 窗口内 | 最近发文 | 间隔 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const kb of summary.knowledge_bases) {
    lines.push(`| ${mdCell(kb.name)} | ${HEALTH_LABEL[kb.health] || kb.health} | ${kb.pool || '-'} 题${kb.rounds !== null ? `（已轮转 ${kb.rounds} 轮）` : ''} | ${kb.progress_pct === null ? '-' : `${kb.progress_pct}%`} | ${kb.published_total} | ${kb.published_in_window} | ${kb.last_date || '-'} | ${kb.gap_days === null ? '-' : `${kb.gap_days} 天`} |`);
  }
  lines.push('');

  for (const kb of summary.knowledge_bases) {
    lines.push(`## ${kb.name}`);
    lines.push('');
    const live = kb.live
      ? (typeof kb.live.content_count === 'number'
        ? ` · 知识库共 ${kb.live.content_count} 个条目${kb.live.member_count != null ? `，${kb.live.member_count} 位成员` : ''}`
        : ` · 知识库根目录 ${kb.live.rootFiles} 个条目，${kb.live.folders} 个文件夹（未递归）`)
      : '';
    lines.push(`下一篇：${kb.next_topic ? `《${truncate(kb.next_topic, 50)}》` : '-'}（索引 ${kb.next_index ?? '-'}${kb.next_topic ? `/${kb.pool}` : ''}）${live}`);
    const cats = Object.entries(kb.by_category_window);
    if (cats.length) {
      lines.push(`窗口内板块分布：${cats.map(([c, n]) => `${c || '（未分类）'} ${n}`).join('，')}`);
    }
    if (kb.recent.length) {
      lines.push('最近发布：');
      for (const r of kb.recent) lines.push(`- ${r.date} ${mdCell(r.title)}${r.category ? `（${mdCell(r.category)}）` : ''}`);
    }
    if (kb.anomalies.length) {
      lines.push('异常：');
      for (const a of kb.anomalies) lines.push(`- [${a.severity}] ${a.message}`);
    }
    lines.push('');
  }

  lines.push('## 建议动作');
  lines.push('');
  for (const a of summary.actions) lines.push(`- ${a}`);
  lines.push('');
  lines.push(`> 日期按 UTC 计算，与 publish.cjs 的 last_date 口径一致。${live ? '知识库条目数/成员数来自 search_knowledge_base 的 content_count / member_count。' : '本次未拉取知识库条目数（--no-kb）。'}`);
  return lines.join('\n');
}

module.exports = {
  defaultPublisherDir,
  readJson,
  parsePublisherTopics,
  computeSummary,
  renderSummaryMarkdown,
};
