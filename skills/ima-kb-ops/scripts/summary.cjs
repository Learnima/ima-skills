#!/usr/bin/env node
/**
 * 知识号运营摘要（只读）：读 nbder-ima-publisher 的 topics.json + publisher-state.json，
 * 可选拉取各知识库条目数/成员数，输出每个知识库的发文节奏、选题池进度、异常清单与建议动作。
 *
 * 用法：
 *   node scripts/summary.cjs                      # 近 7 天；含知识库条目数（需 nbder-ima-skill 凭证）
 *   node scripts/summary.cjs --no-kb              # 纯离线，只读状态文件
 *   node scripts/summary.cjs --days 14 --stale-days 3
 *   node scripts/summary.cjs --state <path> --topics <path>
 *   node scripts/summary.cjs --json               # stdout 只输出 JSON
 *   node scripts/summary.cjs --save reports/weekly
 *
 * 退出码：0 正常；1 运行错误。日期按 UTC 计算，与 publish.cjs 的 last_date 口径一致。
 */

const fs = require('fs');
const path = require('path');
const { parseArgs, saveReport, makeLogger, todayUtc, isValidDate } = require('../lib/cli.cjs');
const {
  loadImaApi, makeCtx, ImaApiError, getKnowledgeBaseInfo, listKnowledgeItems, listKnowledgeBases,
  STALE_KB_ID_CODE,
} = require('../lib/ima-client.cjs');
const { defaultPublisherDir, readJson, parsePublisherTopics, computeSummary, renderSummaryMarkdown } = require('../lib/ops-summary.cjs');

const HELP = `知识号运营摘要（只读）

用法：node scripts/summary.cjs [选项]

数据来源默认取同级 nbder-ima-publisher/publisher/ 下的 topics.json 与 publisher-state.json。
选项：
  --state <path>        publisher-state.json 路径
  --topics <path>       topics.json 路径（schemaVersion 2）
  --days <n>            统计窗口天数（默认 7）
  --stale-days <n>      超过多少天没发文算停更（默认 2，按每日一发）
  --today <YYYY-MM-DD>  覆盖"今天"（补算历史周报时用）
  --no-kb               不调用 IMA API，纯离线
  --profile <name>      nbder-ima-skill 的凭证 profile
  --json                stdout 只输出 JSON
  --save <path>         不带扩展名；写 <path>.json 与 <path>.md
  --debug               打印定位细节
  --help                本帮助
`;

const SPEC = {
  '--state': { type: 'string' },
  '--topics': { type: 'string' },
  '--days': { type: 'int', default: 7, min: 1 },
  '--stale-days': { type: 'int', default: 2, min: 1 },
  '--today': { type: 'string' },
  '--no-kb': { type: 'boolean' },
  '--profile': { type: 'string' },
  '--json': { type: 'boolean' },
  '--save': { type: 'string' },
  '--debug': { type: 'boolean' },
  '--help': { type: 'boolean' },
};

/** 兜底：没有名称可搜时，用根目录列表估算（根目录文件 + 文档形状的 folder.file_number）。 */
function estimateTotal(items) {
  const rootFiles = items.files.length;
  const inFolders = items.folders.reduce((n, f) => n + (Number(f.file_number) || 0), 0);
  return { rootFiles, folders: items.folders.length, estimatedTotal: rootFiles + inFolders, pages: items.pages };
}

/**
 * 取一个知识库的实时数据：校验 kbId 可用；失效（220004）时按名称重解析并记录问题。
 * 返回 { id, live, issue }，issue 为 null 或 { rule: 'stale-kb-id', ... }。
 */
async function fetchLive(ctx, kbId, kbName) {
  try {
    await getKnowledgeBaseInfo(ctx, [kbId]);
  } catch (err) {
    if (err.code !== STALE_KB_ID_CODE) throw err;
    if (!kbName) throw new ImaApiError(`知识库 ID「${kbId}」已失效（220004）`, { code: STALE_KB_ID_CODE });
    const found = (await listKnowledgeBases(ctx, { query: kbName })).filter((kb) => kb.name.trim().toLowerCase() === kbName.trim().toLowerCase());
    if (found.length !== 1) {
      throw new ImaApiError(`知识库 ID「${kbId}」已失效（220004），按名称「${kbName}」解析到 ${found.length} 个候选`, { code: STALE_KB_ID_CODE });
    }
    const fresh = found[0];
    return {
      id: fresh.id,
      live: { content_count: fresh.content_count, member_count: fresh.member_count, source: 'search' },
      issue: {
        rule: 'stale-kb-id',
        severity: 'high',
        fresh_id: fresh.id,
        message: `topics.json 的 kbId「${kbId}」已失效（220004），实际为「${fresh.id}」；publisher 的 openapi 模式会因此失败，请更新 topics.json`,
      },
    };
  }
  if (kbName) {
    const found = (await listKnowledgeBases(ctx, { query: kbName })).find((kb) => kb.id === kbId);
    if (found) return { id: kbId, live: { content_count: found.content_count, member_count: found.member_count, source: 'search' }, issue: null };
  }
  const items = await listKnowledgeItems(ctx, kbId);
  return { id: kbId, live: { ...estimateTotal(items), source: 'root-listing' }, issue: null };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), SPEC);
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.today && !isValidDate(opts.today)) throw new Error('--today 需要 YYYY-MM-DD 格式');
  // 进度全部走 stderr，保证 stdout 只有报告
  const log = makeLogger({ quiet: false, debug: opts.debug, stdout: process.stderr });

  const dir = defaultPublisherDir();
  const topicsFile = opts.topics || (dir ? path.join(dir, 'publisher', 'topics.json') : null);
  const stateFile = opts.state || (dir ? path.join(dir, 'publisher', 'publisher-state.json') : null);
  if (!topicsFile) {
    throw new Error('未找到 nbder-ima-publisher/publisher/topics.json；请用 --topics 指定，或设置 IMA_PUBLISHER_DIR');
  }
  const topics = parsePublisherTopics(readJson(topicsFile), topicsFile);
  log(`选题池：${topicsFile}（${topics.kbs.length} 个知识库）`, 'debug');

  let state = { schemaVersion: 2, byKb: {} };
  if (stateFile && fs.existsSync(stateFile)) {
    const raw = readJson(stateFile);
    state = raw && raw.byKb ? raw : { schemaVersion: 2, byKb: {}, _legacy: raw };
    log(`状态：${stateFile}（${Object.keys(state.byKb).length} 个知识库有记录）`, 'debug');
  } else {
    log(`未找到状态文件${stateFile ? `（${stateFile}）` : ''}，按"从未发布"计算`, 'warn');
  }

  const liveCounts = {};
  const extraAnomalies = {};
  const liveErrors = [];
  if (!opts.noKb) {
    const { imaApi, scriptPath } = loadImaApi();
    log(`ima_api.cjs：${scriptPath}`, 'debug');
    const ctx = makeCtx({ imaApi, profile: opts.profile, debug: opts.debug, log });
    const kbIds = [...new Set([...topics.kbs.map((kb) => kb.kbId), ...Object.keys(state.byKb)])].filter(Boolean);
    for (let i = 0; i < kbIds.length; i += 1) {
      const kbId = kbIds[i];
      const meta = topics.kbs.find((kb) => kb.kbId === kbId);
      const name = (meta && meta.kbName) || ((state.byKb[kbId] || {}).published || []).slice(-1)[0]?.kb_name || kbId;
      try {
        const r = await fetchLive(ctx, kbId, (meta && meta.kbName) || '');
        liveCounts[kbId] = r.live;
        if (r.issue) {
          extraAnomalies[kbId] = [r.issue];
          log(`${name}：kbId 已失效，实际为 ${r.id}`, 'warn');
        }
        log(`[${i + 1}/${kbIds.length}] ${name}：${r.live.content_count ?? '约 ' + r.live.estimatedTotal} 个条目${r.live.member_count != null ? `，${r.live.member_count} 位成员` : ''}`, 'info');
      } catch (err) {
        log(`[${i + 1}/${kbIds.length}] ${name} 实时数据获取失败：${err.msg || err.message}`, 'warn');
        liveErrors.push({ kbId, name, message: err.msg || err.message });
      }
      if (i < kbIds.length - 1) await new Promise((r) => setTimeout(r, 200));
    }
  }

  const today = opts.today || todayUtc();
  const summary = computeSummary({
    state,
    topics,
    today,
    days: opts.days,
    staleDays: opts.staleDays,
    liveCounts,
    extraAnomalies,
    fileExists: (file) => {
      try {
        return fs.statSync(path.isAbsolute(file) ? file : path.join(dir || process.cwd(), 'publisher', file)).isFile();
      } catch {
        return false;
      }
    },
  });
  // 与 audit 报告保持同一层：window / totals / knowledge_bases / actions 直接挂在顶层
  const report = {
    generated_at: new Date().toISOString(),
    sources: { topics: topicsFile, state: stateFile, live_counts: !opts.noKb, profile: opts.profile || 'default' },
    live_errors: liveErrors,
    ...summary,
  };
  const markdown = renderSummaryMarkdown(summary, { live: !opts.noKb });

  if (opts.save) {
    const saved = saveReport(opts.save, { json: report, markdown });
    log(`已写入 ${saved.jsonPath} 与 ${saved.mdPath}`, 'info');
  }
  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : markdown);
  return 0;
}

if (require.main === module) {
  // 用 exitCode 而不是 exit()：Windows 下 exit() 可能在管道句柄关闭时触发 libuv 断言崩溃
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(JSON.stringify({ code: typeof err.code === 'number' ? err.code : -100, msg: err.msg || err.message || '未知错误' }));
      process.exitCode = 1;
    });
}

module.exports = { estimateTotal, fetchLive, SPEC };
