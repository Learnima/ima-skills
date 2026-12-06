#!/usr/bin/env node
/**
 * 笔记内容准备（纯函数）：UTF-8 强校验、H1 标题归一、add_knowledge 标题提取。
 *
 * 背景：nbder-ima-skill（基于官方 1.1.10）的 import_doc 没有 title 字段（ImportNoteReq 只有 content / content_format /
 * folder_id / folder_name），标题来自正文第一个 `# ` 行。很多调用方（包括 nbder-ima-publisher）
 * 习惯传 title，结果被服务端静默忽略。这里统一在写入前保证正文有 H1。
 */

const fs = require('fs');

const H1_RE = /^#\s+(.+?)\s*#*\s*$/m;

function toError(message) {
  const e = new Error(message);
  e.code = -100;
  return e;
}

/** 严格 UTF-8 解码：非法字节直接抛错（nbder-ima-skill 的强制要求，乱码不可逆）。 */
function decodeUtf8Strict(buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw toError('内容不是合法 UTF-8（nbder-ima-skill 要求笔记写入前必须校验，乱码不可逆）。请先转码再试。');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\uFFFD')) {
    const e = toError('内容中含 U+FFFD 替换字符，说明此前已被错误解码过；为避免乱码请从原始来源重新读取。');
    e.warning_only = false;
    throw e;
  }
  return text;
}

function firstH1(markdown) {
  const m = H1_RE.exec(markdown);
  return m ? m[1].trim() : null;
}

/** 从正文推断 add_knowledge 用的标题：H1 → 首个非空行（截断）。 */
function extractTitle(markdown, max = 60) {
  const h1 = firstH1(markdown);
  if (h1) return h1;
  const line = String(markdown || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*>\s]+/, '').trim())
    .find(Boolean);
  if (!line) return '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * 准备写入内容。
 * @param {object} p
 * @param {string} [p.file]     本地 Markdown 文件路径（原始字节读取，严格 UTF-8）
 * @param {string} [p.content]  直接给出的正文（字符串）
 * @param {string} [p.title]    可选标题；正文无 H1 时前置为 `# title`
 */
function prepareNoteContent({ file, content, title } = {}) {
  const provided = String(title ?? '').trim();
  let markdown;
  let source;
  let bytes;
  if (file) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      throw toError(`无法读取文件 ${file}：${err.message}`);
    }
    bytes = buf.length;
    markdown = decodeUtf8Strict(buf);
    source = file;
  } else if (typeof content === 'string') {
    markdown = content;
    bytes = Buffer.byteLength(content, 'utf8');
    source = '--content';
  } else {
    throw toError('需要 --file <path> 或 --content <text> 之一（或用 --note-id 挂接已有笔记）');
  }

  markdown = markdown.replace(/\r\n/g, '\n').trimEnd();
  if (!markdown.trim()) throw toError('笔记内容为空');

  // 正文自带 H1 时以正文为准（笔记标题与挂库标题保持一致）；--title 只在正文缺 H1 时生效
  const existing = firstH1(markdown);
  let finalTitle;
  let titleIgnored = false;
  if (existing) {
    finalTitle = existing;
    titleIgnored = Boolean(provided && provided !== existing);
  } else {
    if (!provided) {
      throw toError('正文没有 `# 标题` 行且未提供 --title；IMA 笔记标题取自正文 H1，请二选一。');
    }
    markdown = `# ${provided}\n\n${markdown}`;
    finalTitle = provided;
  }

  return {
    content: markdown,
    title: finalTitle,
    bytes,
    source,
    h1_in_body: Boolean(existing),
    title_ignored: titleIgnored,
    lines: markdown.split('\n').length,
  };
}

/** 组装 import_doc 请求体（不传 title：接口没有该字段）。 */
function buildImportDocBody(note, { folderId, folderName } = {}) {
  const body = { content_format: 1, content: note.content };
  if (folderId) body.folder_id = folderId;
  else if (folderName) body.folder_name = folderName;
  return body;
}

function buildAddKnowledgeBody({ noteId, title, knowledgeBaseId, folderId }) {
  return {
    media_type: 11,
    note_info: { content_id: noteId },
    title,
    knowledge_base_id: knowledgeBaseId,
    ...(folderId ? { folder_id: folderId } : {}),
  };
}

module.exports = {
  decodeUtf8Strict,
  firstH1,
  extractTitle,
  prepareNoteContent,
  buildImportDocBody,
  buildAddKnowledgeBody,
};
