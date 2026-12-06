#!/usr/bin/env node
/**
 * 笔记挂库（写入 IMA；本技能的另一个写入脚本是 import-urls.cjs）：新建笔记（import_doc）→ 关联到知识库（add_knowledge media_type=11），
 * 或把已有笔记（--note-id）挂到知识库。发布与对话沉淀共用这一条链路。
 *
 * 用法：
 *   node scripts/note-to-kb.cjs --file draft.md --kb-name "AI漫剧知识库集中营"           # 正文需有 H1，或加 --title
 *   node scripts/note-to-kb.cjs --content "# 标题\n正文" --kb <kbId>
 *   node scripts/note-to-kb.cjs --note-id <noteId> --kb <kbId> [--folder <folderId>]     # 挂接已有笔记
 *   node scripts/note-to-kb.cjs --file draft.md --title "自定义标题" --no-attach        # 只建笔记
 *   加 --dry-run 只做校验与解析，不写入任何内容
 *
 * 安全：
 *   - 两步都是写操作。--dry-run 默认关闭，但永远先解析目标知识库再写入
 *   - 若第一步（建笔记）成功、第二步（挂库）失败，错误信息会带上 note_id 和可直接重试的命令，避免重复建笔记
 *   - import_doc 没有 title 字段，标题来自正文 H1；本脚本在正文缺 H1 时自动前置 `# <title>`
 */

const { parseArgs, makeLogger } = require('../lib/cli.cjs');
const { loadImaApi, makeCtx, callIma, resolveKnowledgeBases, assertKnowledgeBaseUsable } = require('../lib/ima-client.cjs');
const { prepareNoteContent, buildImportDocBody, buildAddKnowledgeBody } = require('../lib/note-content.cjs');

const HELP = `笔记挂库：新建笔记并关联到知识库，或把已有笔记挂到知识库

用法：node scripts/note-to-kb.cjs --file <path.md> | --content <text> | --note-id <id> --kb <id> | --kb-name <name>

来源（三选一）：
  --file <path>        Markdown 文件（严格 UTF-8 校验）
  --content <text>     直接给出正文
  --note-id <id>       已有笔记，只做挂库
目标：
  --kb <id>            知识库 ID
  --kb-name <name>     知识库名称（精确匹配）
  --folder <id>        挂到知识库内某文件夹（可省略 = 根目录）
  --note-folder <id|name>  新建笔记放入某笔记本（对应 import_doc 的 folder_id / folder_name）
其它：
  --title <text>       正文缺 H1 时的标题；正文已有 H1 则以正文为准
  --no-attach          只建笔记，不挂库
  --dry-run            只校验与解析，不写入
  --profile <name>     nbder-ima-skill 的凭证 profile
  --json               stdout 输出 JSON（默认即 JSON）
  --debug
  --help
`;

const SPEC = {
  '--file': { type: 'string' },
  '--content': { type: 'string' },
  '--note-id': { type: 'string' },
  '--title': { type: 'string' },
  '--kb': { type: 'string' },
  '--kb-name': { type: 'string' },
  '--folder': { type: 'string' },
  '--note-folder': { type: 'string' },
  '--no-attach': { type: 'boolean' },
  '--dry-run': { type: 'boolean' },
  '--profile': { type: 'string' },
  '--json': { type: 'boolean', default: true },
  '--debug': { type: 'boolean' },
  '--help': { type: 'boolean' },
};

async function main() {
  const opts = parseArgs(process.argv.slice(2), SPEC);
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const log = makeLogger({ quiet: true, debug: opts.debug });

  const sources = [opts.file, opts.content !== undefined, opts.noteId].filter(Boolean).length;
  if (sources === 0) throw new Error('需要 --file / --content / --note-id 之一');
  if (sources > 1) throw new Error('--file / --content / --note-id 只能选一种');
  if (!opts.noAttach && !opts.kb && !opts.kbName) throw new Error('需要 --kb <id> 或 --kb-name <name>（或加 --no-attach 只建笔记）');
  if (opts.kb && opts.kbName) throw new Error('--kb 与 --kb-name 只能选一种');
  if (opts.noteId && opts.title) log('已有笔记忽略 --title', 'warn');
  if (opts.noteId && opts.noteFolder) log('--note-id 模式下 --note-folder 无效', 'warn');

  // 1. 本地校验（不发请求）
  const note = opts.noteId ? null : prepareNoteContent({ file: opts.file, content: opts.content, title: opts.title });
  if (note && note.title_ignored) log(`正文自带 H1「${note.title}」，忽略 --title`, 'warn');
  const displayTitle = note ? note.title : opts.title || '';

  const { imaApi, scriptPath } = loadImaApi();
  log(`ima_api.cjs：${scriptPath}`, 'debug');
  const ctx = makeCtx({ imaApi, profile: opts.profile, debug: opts.debug, log });

  // 2. 解析目标知识库（只读）。--kb 直传的 ID 必须先经服务端校验：
  //    旧格式 ID 会返回 220004，不先拦住就会出现"笔记建好了却挂不上库"
  let kb = null;
  if (!opts.noAttach) {
    const { matched, errors } = await resolveKnowledgeBases(ctx, {
      ids: opts.kb ? [opts.kb] : [],
      names: opts.kbName ? [opts.kbName] : [],
    });
    if (errors.length) throw new Error(errors.join('；'));
    if (!matched.length) throw new Error('未找到目标知识库');
    if (matched.length > 1) {
      throw new Error(`有 ${matched.length} 个同名知识库：${matched.map((k) => k.name).join('、')}，请改用 --kb <id>`);
    }
    kb = matched[0];
    if (!kb.name) {
      // 按 ID 直传：确认可用并回填名称
      kb = { id: kb.id, name: (await assertKnowledgeBaseUsable(ctx, kb.id)).name };
    }
  }

  let noteFolderId = '';
  let noteFolderName = '';
  if (note && opts.noteFolder) {
    // 文件夹 ID 形如 user_list_xxx；其它一律当名称
    if (/^user_list_/.test(opts.noteFolder)) noteFolderId = opts.noteFolder;
    else noteFolderName = opts.noteFolder;
  }

  const plan = {
    dry_run: opts.dryRun,
    source: opts.noteId ? 'note-id' : note.source,
    title: displayTitle,
    content_bytes: note ? note.bytes : null,
    content_lines: note ? note.lines : null,
    knowledge_base: kb ? { id: kb.id, name: kb.name || '' } : null,
    folder_id: opts.folder || null,
    note_folder: noteFolderId || noteFolderName || null,
    steps: [
      ...(note ? ['import_doc'] : []),
      ...(kb ? ['add_knowledge(media_type=11)'] : []),
    ],
  };

  if (opts.dryRun) {
    process.stdout.write(`${JSON.stringify({ code: 0, msg: 'dry-run，未写入', data: { ...plan, note_id: opts.noteId || null } }, null, 2)}\n`);
    return 0;
  }

  // 3. 写入
  const result = { ...plan, created: false, note_id: opts.noteId || null, media_id: null };
  if (note) {
    const data = await callIma(ctx, 'openapi/note/v1/import_doc', buildImportDocBody(note, { folderId: noteFolderId, folderName: noteFolderName }));
    const noteId = data && data.note_id;
    if (!noteId) throw new Error('import_doc 成功但未返回 note_id，已停止，不继续挂库');
    result.created = true;
    result.note_id = noteId;
    log(`笔记已创建：${noteId}`, 'info');
  }

  if (kb) {
    try {
      const data = await callIma(ctx, 'openapi/wiki/v1/add_knowledge', buildAddKnowledgeBody({
        noteId: result.note_id,
        title: displayTitle || '未命名笔记',
        knowledgeBaseId: kb.id,
        folderId: opts.folder,
      }));
      result.media_id = (data && data.media_id) || null;
    } catch (err) {
      const retry = `node scripts/note-to-kb.cjs --note-id ${result.note_id} --kb ${kb.id}${opts.folder ? ` --folder ${opts.folder}` : ''}`;
      const e = new Error(`笔记 ${result.created ? '已创建但' : ''}挂库失败：${err.msg || err.message}。为避免重复建笔记，请用以下命令重试挂库：${retry}`);
      e.code = typeof err.code === 'number' ? err.code : -100;
      e.note_id = result.note_id;
      throw e;
    }
  }

  process.stdout.write(`${JSON.stringify({ code: 0, msg: 'success', data: result }, null, 2)}\n`);
  return 0;
}

if (require.main === module) {
  // 用 exitCode 而不是 exit()：Windows 下 exit() 可能在管道句柄关闭时触发 libuv 断言崩溃
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(JSON.stringify({ code: typeof err.code === 'number' ? err.code : -100, msg: err.msg || err.message || '未知错误', ...(err.note_id ? { note_id: err.note_id } : {}) }));
      process.exitCode = 1;
    });
}

module.exports = { SPEC };
