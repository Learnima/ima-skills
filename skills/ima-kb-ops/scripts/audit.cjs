#!/usr/bin/env node
/**
 * 知识库巡检（只读）：扫描重复标题、弱标题、空简介、空文件夹、根目录堆积、失效的知识库 ID，输出 JSON + Markdown。
 *
 * 用法：
 *   node scripts/audit.cjs                          # 默认：巡检 nbder-ima-publisher 选题池里的全部知识库
 *   node scripts/audit.cjs --kb ima_kb_xxxxxxxx     # 指定 ID，可重复
 *   node scripts/audit.cjs --kb-name "AI漫剧知识库集中营"
 *   node scripts/audit.cjs --all --max-kb 20        # 当前账号下前 20 个知识库
 *   node scripts/audit.cjs --recurse --max-depth 2  # 连子文件夹一起扫
 *   node scripts/audit.cjs --save reports/audit     # 写 reports/audit.json + reports/audit.md
 *   node scripts/audit.cjs --json                   # 只输出 JSON（stdout）
 *
 * 退出码：0 正常；1 运行错误；2 指定了 --fail-on 且达到阈值（适合定时任务告警）。
 * 依赖：nbder-ima-skill（ima_api.cjs）已安装且凭证已配置；凭证/profile 规则全部沿用。无需另装官方包。
 */

const path = require('path');
const { parseArgs, saveReport, makeLogger } = require('../lib/cli.cjs');
const {
  loadImaApi, makeCtx, ImaApiError, listKnowledgeBases, getKnowledgeBaseInfo, listKnowledgeItems, resolveKnowledgeBases,
  STALE_KB_ID_CODE,
} = require('../lib/ima-client.cjs');
const { auditKnowledgeBase, summarizeAudits, renderAuditMarkdown } = require('../lib/rules.cjs');
const { defaultPublisherDir, readJson, parsePublisherTopics } = require('../lib/ops-summary.cjs');

const HELP = `知识库巡检（只读）

用法：node scripts/audit.cjs [范围] [选项]

范围（不指定时默认 --publisher）：
  --publisher              巡检 nbder-ima-publisher/publisher/topics.json 里的全部知识库
  --kb <id>                知识库 ID（形如 ima_kb_xxxxxxxx），可重复
  --kb-name <name>         知识库名称（精确匹配），可重复
  --all                    当前账号下全部知识库，受 --max-kb 限制
选项：
  --max-kb <n>             --all 时最多处理多少个（默认 50）
  --recurse                递归扫描子文件夹（默认只扫根目录）
  --max-depth <n>          递归深度（默认 3）
  --min-title-len <n>      中文标题少于此字数视为过短（默认 2；纯英文阈值 4）
  --ignore-rule <rule>     忽略某规则，可重复：duplicate-title duplicate-variant weak-title
                           empty-description no-recommended-questions empty-folder root-clutter stale-kb-id
  --fail-on high|medium    发现达到该严重度的问题时以退出码 2 结束
  --delay-ms <n>           每个知识库之间的间隔毫秒（默认 200，防频控）
  --profile <name>         nbder-ima-skill 的凭证 profile
  --json                   stdout 只输出 JSON
  --save <path>            不带扩展名；写 <path>.json 与 <path>.md
  --debug                  打印重试与定位细节
  --help                   本帮助
`;

const SPEC = {
  '--publisher': { type: 'boolean' },
  '--kb': { type: 'string', repeatable: true },
  '--kb-name': { type: 'string', repeatable: true },
  '--all': { type: 'boolean' },
  '--max-kb': { type: 'int', default: 50, min: 1 },
  '--recurse': { type: 'boolean' },
  '--max-depth': { type: 'int', default: 3, min: 1 },
  '--min-title-len': { type: 'int', default: 2, min: 1 },
  '--ignore-rule': { type: 'string', repeatable: true },
  '--fail-on': { type: 'string', default: '' },
  '--delay-ms': { type: 'int', default: 200 },
  '--profile': { type: 'string' },
  '--json': { type: 'boolean' },
  '--save': { type: 'string' },
  '--debug': { type: 'boolean' },
  '--help': { type: 'boolean' },
};

const KNOWN_RULES = new Set([
  'duplicate-title', 'duplicate-variant', 'weak-title', 'empty-description',
  'no-recommended-questions', 'empty-folder', 'root-clutter', 'stale-kb-id',
]);

/**
 * 拉取一个知识库的条目：根目录 + （可选）子文件夹 BFS 到 maxDepth。
 * 文件夹以 media_id 作为 folder_id 深入；记录每个文件夹实际子项数用于判空。
 */
async function collectKnowledgeBase(ctx, kbId, { recurse, maxDepth, onPage } = {}) {
  const root = await listKnowledgeItems(ctx, kbId);
  const files = new Map(root.files.map((f) => [f.media_id, f]));
  const folders = new Map(root.folders.map((f) => [f.folder_id, f]));
  const folderCounts = new Map();
  let pages = root.pages;
  const rootFileCount = root.files.length;
  if (onPage) onPage({ folder: null, pages: root.pages, files: root.files.length, folders: root.folders.length });

  if (recurse && maxDepth > 0 && root.folders.length) {
    const queue = root.folders.map((f) => ({ id: f.folder_id, depth: 1 }));
    const visited = new Set();
    while (queue.length) {
      const { id, depth } = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      const sub = await listKnowledgeItems(ctx, kbId, id);
      pages += sub.pages;
      folderCounts.set(id, { files: sub.files.length, folders: sub.folders.length });
      if (onPage) onPage({ folder: (folders.get(id) || {}).name || id, pages: sub.pages, files: sub.files.length, folders: sub.folders.length });
      for (const f of sub.folders) {
        if (!folders.has(f.folder_id)) folders.set(f.folder_id, f);
        if (depth < maxDepth && !visited.has(f.folder_id)) queue.push({ id: f.folder_id, depth: depth + 1 });
      }
      for (const file of sub.files) {
        if (!files.has(file.media_id)) files.set(file.media_id, file);
      }
    }
  }
  // 未下探的文件夹不进入 folderCounts，rules 据此跳过空文件夹判定
  return {
    files: [...files.values()],
    folders: [...folders.values()].map(({ raw, ...rest }) => rest),
    folderCounts,
    rootFileCount,
    pages,
  };
}

function resolveTargets(opts, log) {
  const selectors = { publisher: opts.publisher, kb: opts.kb.length > 0, name: opts.kbName.length > 0, all: opts.all };
  if (Object.values(selectors).filter(Boolean).length > 1) {
    throw new Error('范围参数只能选一种：--publisher / --kb / --kb-name / --all');
  }
  if (opts.kbName.some((n) => !String(n).trim())) throw new Error('--kb-name 不能为空');

  const targets = { ids: [], names: [], namesById: new Map(), fromPublisher: false, all: false, source: '' };
  if (opts.kb.length) {
    targets.ids = opts.kb;
    targets.source = '--kb';
  } else if (opts.kbName.length) {
    targets.names = opts.kbName;
    targets.source = '--kb-name';
  } else if (opts.all) {
    targets.all = true;
    targets.source = '--all';
  } else {
    const dir = defaultPublisherDir();
    if (opts.publisher && !dir) {
      throw new Error('未找到 nbder-ima-publisher/publisher/topics.json；可用 IMA_PUBLISHER_DIR 指定目录，或改用 --kb / --kb-name / --all');
    }
    if (dir) {
      const topicsFile = path.join(dir, 'publisher', 'topics.json');
      const topics = parsePublisherTopics(readJson(topicsFile), topicsFile);
      for (const kb of topics.kbs) {
        if (kb.kbId) {
          targets.ids.push(kb.kbId);
          targets.namesById.set(kb.kbId, kb.kbName);
        }
      }
      targets.fromPublisher = true;
      targets.source = topicsFile;
      log(`范围：${targets.ids.length} 个知识库（来自 ${topicsFile}）`, 'info');
    } else {
      throw new Error('未指定范围。可用 --publisher / --kb <id> / --kb-name <name> / --all');
    }
  }
  return targets;
}

/**
 * 逐库取元信息。ID 失效（220004，典型是 topics.json 里的旧格式 ID）时按名称重新解析，
 * 返回 refreshed 让调用方记一条 stale-kb-id 问题并提示更新配置。
 */
async function fetchInfoTolerant(ctx, id, knownName) {
  try {
    const infos = await getKnowledgeBaseInfo(ctx, [id]);
    return { id, info: infos[id] || null, refreshed: null };
  } catch (err) {
    if (err.code !== STALE_KB_ID_CODE) throw err;
    if (!knownName) {
      throw new ImaApiError(`知识库 ID「${id}」已失效或为旧格式（当前格式形如 ima_kb_XXXXXXXX）。请通过 nbder-ima-skill 的 search_knowledge_base 重新获取。`, { code: STALE_KB_ID_CODE });
    }
    const { matched, errors } = await resolveKnowledgeBases(ctx, { names: [knownName] });
    if (matched.length !== 1) {
      const detail = errors.join('；') || `候选：${matched.map((k) => `${k.name}(${k.id})`).join('、')}`;
      throw new ImaApiError(`知识库 ID「${id}」已失效（220004），且按名称「${knownName}」无法唯一解析。${detail}`, { code: STALE_KB_ID_CODE });
    }
    return { id: matched[0].id, info: null, refreshed: { from: id, to: matched[0].id } };
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), SPEC);
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  // 进度全部走 stderr，保证 stdout 只有报告
  const log = makeLogger({ quiet: false, debug: opts.debug, stdout: process.stderr });
  for (const rule of opts.ignoreRule) {
    if (!KNOWN_RULES.has(rule)) throw new Error(`未知规则：${rule}。可用：${[...KNOWN_RULES].join(' ')}`);
  }
  if (opts.failOn && !['high', 'medium'].includes(opts.failOn)) {
    throw new Error('--fail-on 只支持 high 或 medium');
  }

  const targets = resolveTargets(opts, log);
  const { imaApi, scriptPath } = loadImaApi();
  log(`ima_api.cjs：${scriptPath}`, 'debug');
  const ctx = makeCtx({ imaApi, profile: opts.profile, debug: opts.debug, log });

  let ids = [...new Set(targets.ids)];
  let errors = [];
  if (targets.all) {
    const all = await listKnowledgeBases(ctx);
    if (all.length > opts.maxKb) log(`共 ${all.length} 个知识库，按 --max-kb 只处理前 ${opts.maxKb} 个`, 'warn');
    ids = all.slice(0, opts.maxKb).map((kb) => kb.id);
  }
  if (targets.names.length) {
    const resolved = await resolveKnowledgeBases(ctx, { names: targets.names });
    for (const kb of resolved.matched) {
      ids.push(kb.id);
      targets.namesById.set(kb.id, kb.name);
    }
    errors = resolved.errors.map((message) => ({ id: '', message }));
  }
  if (!ids.length) {
    throw new Error(errors.length ? errors[0].message : '范围内没有可巡检的知识库');
  }

  log(`开始巡检 ${ids.length} 个知识库（${opts.recurse ? `递归 ${opts.maxDepth} 层` : '仅根目录'}）`, 'info');
  const audits = [];
  for (let i = 0; i < ids.length; i += 1) {
    const requestedId = ids[i];
    const knownName = targets.namesById.get(requestedId) || '';
    const label = knownName || requestedId;
    try {
      const fetched = await fetchInfoTolerant(ctx, requestedId, knownName);
      const id = fetched.id;
      const info = fetched.info || (fetched.refreshed ? (await getKnowledgeBaseInfo(ctx, [id]))[id] || {} : {});
      const collected = await collectKnowledgeBase(ctx, id, {
        recurse: opts.recurse,
        maxDepth: opts.maxDepth,
        onPage: (p) => log(`${label} ${p.folder ? `文件夹「${p.folder}」` : '根目录'}：${p.files} 个条目，${p.folders} 个文件夹（${p.pages} 页）`, 'debug'),
      });
      const audit = auditKnowledgeBase({
        id,
        name: (info && info.name) || knownName || id,
        info: info || {},
        files: collected.files,
        folders: collected.folders,
        recursed: opts.recurse,
        minTitleLen: opts.minTitleLen,
        rootFileCount: collected.rootFileCount,
        folderCounts: collected.folderCounts,
      });
      audit.requested_id = requestedId;
      if (fetched.refreshed) {
        audit.findings.unshift({
          severity: 'high',
          rule: 'stale-kb-id',
          message: `配置里的知识库 ID「${requestedId}」已失效（220004），本次按名称解析为「${id}」；请更新 topics.json 的 kbId，否则 publisher 的 openapi 模式会失败`,
          items: [],
        });
        log(`${label}：kbId 已失效，按名称重新解析为 ${id}`, 'warn');
      }
      audits.push(audit);
      log(`[${i + 1}/${ids.length}] ${audit.name}：${audit.stats.files} 个条目，${audit.stats.folders} 个文件夹，${audit.findings.filter((f) => f.severity === 'high').length} 个高优先级问题`, 'info');
    } catch (err) {
      log(`[${i + 1}/${ids.length}] ${label} 巡检失败：${err.msg || err.message}`, 'error');
      errors.push({ id: requestedId, message: err.msg || err.message });
    }
    if (i < ids.length - 1 && opts.delayMs > 0) await new Promise((r) => setTimeout(r, opts.delayMs));
  }

  const summary = summarizeAudits(audits, { ignoreRules: opts.ignoreRule });
  const report = {
    generated_at: new Date().toISOString(),
    options: {
      source: targets.source,
      recurse: opts.recurse,
      max_depth: opts.maxDepth,
      min_title_len: opts.minTitleLen,
      ignore_rules: opts.ignoreRule,
      profile: opts.profile || 'default',
    },
    summary,
    knowledge_bases: audits,
    errors,
  };
  const markdown = renderAuditMarkdown(report, { ignoreRules: opts.ignoreRule });

  if (opts.save) {
    const saved = saveReport(opts.save, { json: report, markdown });
    log(`已写入 ${saved.jsonPath} 与 ${saved.mdPath}`, 'info');
  }
  process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : markdown);

  if (opts.failOn) {
    const threshold = opts.failOn === 'high' ? summary.by_severity.high : summary.by_severity.high + summary.by_severity.medium;
    if (threshold > 0) {
      log(`--fail-on ${opts.failOn}：发现 ${threshold} 个达到阈值的问题`, 'warn');
      return 2;
    }
  }
  return errors.length && audits.length === 0 ? 1 : 0;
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

module.exports = { collectKnowledgeBase, resolveTargets, fetchInfoTolerant, SPEC, KNOWN_RULES };
