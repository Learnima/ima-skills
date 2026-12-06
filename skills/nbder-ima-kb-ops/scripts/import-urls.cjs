#!/usr/bin/env node
/**
 * 网页补源（会写入 IMA）：把网页 / 公众号文章按批 import_urls 到指定知识库文件夹，并逐条回读验证。
 *
 * 用法：
 *   node scripts/import-urls.cjs --kb-name "AI漫剧知识库集中营" --url https://example.com/a --dry-run
 *   node scripts/import-urls.cjs --kb ima_kb_xxxxxxxx --folder "05-理论与参考" --file urls.txt --wait 600 --save reports/enrich
 *   node scripts/import-urls.cjs --reverify reports/enrich.json --wait 600        # 只读：复查尚未确认的条目
 *   urls.txt 每行一条：`URL` 或 `URL | 特征句`（特征句取自来源正文，用于写入后的检索验证）
 *
 * 安全：
 *   - 写入前先解析目标知识库（旧格式 ID 会得到 220004 与可操作提示）、确认角色不是「普通成员」、解析目标文件夹
 *   - --dry-run 只做上述校验与分批计划，不写入
 *   - import_urls 必须同时带 knowledge_base_id 与 folder_id，urls 每批最多 10 个；某一批整体失败即停止，后面的条目保持「未导入」
 *   - ret_code=0 只代表被受理。只有「已索引」（条目仍在列表中，且按特征句能检索到）才算入库成功，否则退出码 2
 *
 * 退出码：0 全部已索引；1 运行错误；2 有条目未能确认入库（被拒 / 消失 / 未导入 / 尚未确认索引）。
 */

const { parseArgs, makeLogger, saveReport } = require('../lib/cli.cjs');
const {
  loadImaApi, makeCtx, resolveKnowledgeBases, assertKnowledgeBaseUsable, findKnowledgeBaseById, listKnowledgeItems,
} = require('../lib/ima-client.cjs');
const { readJson } = require('../lib/ops-summary.cjs');
const {
  parseUrlEntries, chunk, runImport, verifyImport, summarizeImport, landingOf, nextAction, buildReport, renderImportMarkdown,
  MAX_URLS_PER_CALL,
} = require('../lib/url-import.cjs');

const HELP = `网页补源：把网页 / 公众号文章批量导入知识库，并逐条回读验证（会写入）

用法：node scripts/import-urls.cjs (--kb <id> | --kb-name <name>) (--url <URL>... | --file <path>) [选项]
      node scripts/import-urls.cjs --reverify <report.json> [选项]

来源（可同时用）：
  --url <URL>            一条链接，可重复；可写成 "URL | 特征句"
  --file <path>          清单文件，每行 "URL" 或 "URL | 特征句"；空行与 # 开头的行忽略
目标：
  --kb <id>              知识库 ID（形如 ima_kb_xxxxxxxx）
  --kb-name <name>       知识库名称（精确匹配）
  --folder <name|id>     目标文件夹：名称（根目录下的文件夹，精确匹配）或 folder_id；省略 = 根目录
验证：
  --wait <sec>           最多等多少秒让 IMA 完成解析并重试检索（默认 0 = 只查一次；建议 600）
  --interval <sec>       重试检索的间隔（默认 15）
其它：
  --dry-run              只校验并输出分批计划，不写入
  --save <path>          不带扩展名；写 <path>.json（含 media_id，可供 --reverify 使用）与 <path>.md
  --reverify <path>      只读：读取上次的报告，复查"已入库未确认索引"的条目
  --profile <name>       nbder-ima-skill 的凭证 profile
  --json                 stdout 输出 JSON（默认即 JSON）
  --debug
  --help
`;

const SPEC = {
  '--kb': { type: 'string' },
  '--kb-name': { type: 'string' },
  '--folder': { type: 'string' },
  '--url': { type: 'string', repeatable: true },
  '--file': { type: 'string' },
  '--dry-run': { type: 'boolean' },
  '--wait': { type: 'int', default: 0, min: 0 },
  '--interval': { type: 'int', default: 15, min: 1 },
  '--save': { type: 'string' },
  '--reverify': { type: 'string' },
  '--profile': { type: 'string' },
  '--json': { type: 'boolean', default: true },
  '--debug': { type: 'boolean' },
  '--help': { type: 'boolean' },
};

const MEMBER_ROLE = '普通成员';

/** 解析目标知识库：名称精确匹配或 ID 直传；写操作前确认 ID 可用且角色不是「普通成员」。 */
async function resolveKb(ctx, { kb, kbName }) {
  const { matched, errors } = await resolveKnowledgeBases(ctx, { ids: kb ? [kb] : [], names: kbName ? [kbName] : [] });
  if (errors.length) throw new Error(errors.join('；'));
  if (!matched.length) throw new Error('未找到目标知识库');
  if (matched.length > 1) {
    throw new Error(`有 ${matched.length} 个同名知识库：${matched.map((k) => k.name).join('、')}，请改用 --kb <id>`);
  }
  let hit = matched[0];
  if (!hit.name) {
    // 按 ID 直传：先经服务端校验（旧格式 ID 会得到 220004 与可操作提示），再回填名称
    hit = { id: hit.id, name: (await assertKnowledgeBaseUsable(ctx, hit.id)).name };
  }
  if (!hit.role_type) {
    const found = await findKnowledgeBaseById(ctx, hit.id);
    if (found) hit = { ...hit, name: hit.name || found.name, role_type: found.role_type };
  }
  if (hit.role_type === MEMBER_ROLE) {
    throw new Error(`当前账号在知识库「${hit.name || hit.id}」中是「${MEMBER_ROLE}」，没有写入权限；请在 ima 客户端确认权限，或换一个有写权限的知识库`);
  }
  return { id: hit.id, name: hit.name, role_type: hit.role_type || '' };
}

/** 解析目标文件夹：省略 = 根目录（import_urls 的 folder_id 传知识库 ID）；folder_xxx 视为 ID；否则按根目录下的文件夹名精确匹配。 */
async function resolveFolder(ctx, kb, folderArg) {
  if (!folderArg) return { id: kb.id, name: '根目录' };
  if (/^folder_[A-Za-z0-9_-]+$/.test(folderArg)) return { id: folderArg, name: '' };
  const wanted = folderArg.trim();
  const root = await listKnowledgeItems(ctx, kb.id);
  let hits = root.folders.filter((f) => String(f.name || '').trim() === wanted);
  if (!hits.length) {
    const lower = wanted.toLowerCase();
    hits = root.folders.filter((f) => String(f.name || '').trim().toLowerCase() === lower);
  }
  if (hits.length === 1) return { id: hits[0].folder_id, name: hits[0].name };
  if (!hits.length) {
    const names = root.folders.slice(0, 10).map((f) => f.name).join('、');
    throw new Error(`知识库「${kb.name}」的根目录下没有名为「${wanted}」的文件夹。${names ? `现有：${names}` : '根目录下还没有文件夹'}；子文件夹请传 --folder <folder_id>`);
  }
  throw new Error(`知识库「${kb.name}」的根目录下有 ${hits.length} 个名为「${wanted}」的文件夹，请改用 --folder <folder_id>`);
}

/** 输出报告：落盘、stdout JSON，并按落地状态给出退出码。 */
function emit(report, { save, log, exitFor = report.results }) {
  if (save) {
    const saved = saveReport(save, { json: report, markdown: renderImportMarkdown(report) });
    log(`已写入 ${saved.jsonPath} 与 ${saved.mdPath}`, 'info');
  }
  process.stdout.write(`${JSON.stringify({ code: 0, msg: report.landing === 'verified' ? 'success' : report.next, data: report }, null, 2)}\n`);
  if (report.landing !== 'verified') log(`未能全部确认入库：${report.next}`, 'warn');
  return landingOf(exitFor) === 'verified' ? 0 : 2;
}

async function reverify(ctx, opts, log) {
  const prev = readJson(opts.reverify);
  const data = prev && prev.data ? prev.data : prev;
  if (!data || !data.knowledge_base || !data.knowledge_base.id || !data.folder || !data.folder.id || !Array.isArray(data.results)) {
    throw new Error(`${opts.reverify} 不是 import-urls.cjs 生成的报告`);
  }
  const targets = data.results.filter((r) => r.media_id && (r.status === 'present' || r.status === 'missing'));
  if (!targets.length) {
    process.stdout.write(`${JSON.stringify({ code: 0, msg: '报告里没有需要复查的条目', data }, null, 2)}\n`);
    return 0;
  }
  for (const r of targets) {
    r.status = 'pending';
    r.search_rank = null;
    r.search_error = undefined;
  }
  await verifyImport(ctx, {
    kbId: data.knowledge_base.id,
    folderId: data.folder.id,
    results: data.results,
    wait: opts.wait,
    interval: opts.interval,
    log,
  });
  const report = {
    ...data,
    generated_at: new Date().toISOString(),
    options: { wait: opts.wait, interval: opts.interval },
    summary: summarizeImport(data.results),
    landing: landingOf(data.results),
    next: nextAction(data.results, data.import_error || ''),
  };
  // 退出码只反映本次复查的条目；之前被拒 / 未导入的条目仍在报告里，需要另行处理
  return emit(report, { save: opts.save, log, exitFor: targets });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), SPEC);
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const log = makeLogger({ quiet: true, debug: opts.debug });

  const { imaApi, scriptPath } = loadImaApi();
  log(`ima_api.cjs：${scriptPath}`, 'debug');
  const ctx = makeCtx({ imaApi, profile: opts.profile, debug: opts.debug, log });

  if (opts.reverify) return reverify(ctx, opts, log);

  if (opts.kb && opts.kbName) throw new Error('--kb 与 --kb-name 只能选一种');
  if (!opts.kb && !opts.kbName) throw new Error('需要 --kb <id> 或 --kb-name <name>');
  const entries = parseUrlEntries({ urls: opts.url, file: opts.file });
  const kb = await resolveKb(ctx, opts);
  const folder = await resolveFolder(ctx, kb, opts.folder);
  const plan = {
    dry_run: opts.dryRun,
    knowledge_base: kb,
    folder,
    entries,
    batches: chunk(entries, MAX_URLS_PER_CALL).length,
    verification: {
      with_expect: entries.filter((e) => e.expect).length,
      wait_seconds: opts.wait,
      interval_seconds: opts.interval,
    },
  };

  if (opts.dryRun) {
    process.stdout.write(`${JSON.stringify({ code: 0, msg: 'dry-run，未写入', data: plan }, null, 2)}\n`);
    return 0;
  }

  const { results, importError } = await runImport(ctx, plan, { log });
  await verifyImport(ctx, { kbId: kb.id, folderId: folder.id, results, wait: opts.wait, interval: opts.interval, log });
  const report = buildReport({ plan, results, importError, wait: opts.wait, interval: opts.interval });
  const code = emit(report, { save: opts.save, log });
  if (importError) {
    process.stderr.write(`${JSON.stringify({ code: -100, msg: importError })}\n`);
    return 1;
  }
  return code;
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

module.exports = { SPEC, resolveKb, resolveFolder };
