#!/usr/bin/env node
/**
 * 知识库巡检规则引擎（纯函数，无 I/O）。
 *
 * 输入是 get_knowledge_list / get_knowledge_base 的条目，输出 findings[]。
 * 规则只做"扫描 + 建议"，不修改任何内容；严重度用于排序而非判定对错。
 */

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

// 标题主干命中以下模式 → 弱标题（文件名/默认名/机器生成名，而非内容标题）
const WEAK_TITLE_PATTERNS = [
  { rule: 'weak-title', reason: '默认命名（未命名/无标题/untitled）', re: /^(未命名|无标题|无名称|untitled)/i },
  { rule: 'weak-title', reason: 'Office 默认文件名', re: /^(新建|新)\s*(microsoft\s+)?(word|excel|powerpoint|ppt|文档|文件|笔记|表格|演示)/i },
  { rule: 'weak-title', reason: '泛称（文档/文件/笔记 + 序号）', re: /^(文档|文件|笔记|note|doc|document|新文件|文章)\s*[-_]?\d*$/i },
  { rule: 'weak-title', reason: '截图/导出图片文件名', re: /^(微信图片|mmexport\d*|image\s*\d*|img[_-]?\d+|dscn?\d+|pv\d+|screenshot[\s_-]*|截图|屏幕截图|录屏)/i },
  { rule: 'weak-title', reason: '机器生成前缀（tencent_/qq_ 等）', re: /^(tencent[_-]|qq[_-]?\d{4,}|wangwangsen_\d)/i },
  { rule: 'weak-title', reason: '仅日期/时间', re: /^\d{4}[-/.年]?\d{1,2}[-/.月]?\d{1,2}日?([ t]\d{1,2}[:：]\d{2}(:\d{2})?)?$/i },
  { rule: 'weak-title', reason: '纯数字', re: /^\d+$/ },
  { rule: 'weak-title', reason: '哈希/随机串', re: /^(?=.*\d)[a-z0-9]{18,}$/i },
  { rule: 'weak-title', reason: '裸 URL 或域名', re: /^(https?:\/\/|www\.)|^[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|cn|org|net|io|ai|dev|top|xyz)(\/|$)/i },
];

const EXT_RE = /\.[a-z0-9]{1,6}$/i;

/**
 * 去掉扩展名、"副本/(1)"后缀、系统去重后缀，得到用于判重的键。
 * 实测 IMA 对重名条目会追加 `_260911000046_1.` 这类「12 位时间戳[_序号].」后缀，要一并剥掉才能和原文归为一组。
 */
function normalizeTitle(raw) {
  const full = String(raw ?? '')
    .replace(/\u200b/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const stem = full.replace(EXT_RE, '').trim();
  const key = stem
    .replace(/\s*[(（]\d+[)）]\s*$/, '')
    .replace(/\s*[-—_]\s*副本\s*$/, '')
    .replace(/\s*-\s*(copy|副本)\s*\d*$/i, '')
    .replace(/_?\d{8,14}(?:_\d+)?\.?$/, '')
    // 列表接口会把长标题截断成 `..` / `...`，点数不稳定，统一剥掉
    .replace(/\.+$/, '')
    .trim();
  return { full, stem, key };
}

function titleStem(raw) {
  return String(raw ?? '').replace(/\u200b/g, '').trim().replace(EXT_RE, '').trim();
}

/** 纯文本长度（CJK 每字算 1，与 JS length 一致）。 */
function visibleLength(text) {
  return Array.from(String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '')).length;
}

function folderLabel(file, folderNameById) {
  if (!file.parent_folder_id) return '根目录';
  return folderNameById.get(file.parent_folder_id) || '子文件夹';
}

/**
 * 重复标题：key 相同视为同一主题。
 *  - full 完全相同：同文件夹 high（很可能真重复），跨文件夹 medium
 *  - key 相同但 full 不同（格式/后缀/副本差异）：low
 */
function detectDuplicates(files) {
  const byKey = new Map();
  for (const file of files) {
    const { full, key } = normalizeTitle(file.title);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ file, full });
  }
  const findings = [];
  for (const [key, group] of byKey) {
    if (group.length < 2) continue;
    const byFull = new Map();
    for (const g of group) {
      if (!byFull.has(g.full)) byFull.set(g.full, []);
      byFull.get(g.full).push(g);
    }
    for (const [full, same] of byFull) {
      if (same.length < 2) continue;
      const folders = new Set(same.map((g) => g.file.parent_folder_id || ''));
      const sameFolder = folders.size === 1;
      findings.push({
        severity: sameFolder ? 'high' : 'medium',
        rule: 'duplicate-title',
        message: sameFolder
          ? `同一文件夹内有 ${same.length} 个同名条目「${same[0].file.title}」`
          : `跨文件夹有 ${same.length} 个同名条目「${same[0].file.title}」`,
        items: same.map((g) => toFileItem(g.file, full)),
      });
    }
    const variants = group.filter((g) => byFull.get(g.full).length < 2);
    if (variants.length >= 2) {
      findings.push({
        severity: 'low',
        rule: 'duplicate-variant',
        message: `「${key}」存在 ${variants.length} 个同名变体（格式/后缀/副本不同）`,
        items: variants.map((g) => toFileItem(g.file, g.full)),
      });
    } else if (variants.length === 1 && byFull.size >= 2) {
      // 某一个精确重复组之外还有一个变体：并入 low 提示
      findings.push({
        severity: 'low',
        rule: 'duplicate-variant',
        message: `「${key}」有 1 个同名变体`,
        items: variants.map((g) => toFileItem(g.file, g.full)),
      });
    }
  }
  return findings;
}

function toFileItem(file, normalizedFull) {
  return {
    media_id: file.media_id,
    title: file.title,
    parent_folder_id: file.parent_folder_id || '',
    normalized: normalizedFull,
  };
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * 标题过短的阈值：含中文时按 minTitleLen；纯 ASCII 标题（a1 / tmp / new）要更长才算有意义，
 * 否则 OKR / KPI 这类 3 字母缩写不会被误伤（阈值 4）。
 */
function shortTitleLimit(stem, minTitleLen) {
  return CJK_RE.test(stem) ? minTitleLen : Math.max(minTitleLen, 4);
}

/** 弱标题：按规则分组，每条规则一个 finding，items 为命中的条目。 */
function detectWeakTitles(files, { minTitleLen = 2 } = {}) {
  const hit = new Map();
  const short = [];
  for (const file of files) {
    const stem = titleStem(file.title);
    const matched = WEAK_TITLE_PATTERNS.find((p) => p.re.test(stem));
    if (matched) {
      if (!hit.has(matched.reason)) hit.set(matched.reason, []);
      hit.get(matched.reason).push(file);
    } else if (visibleLength(stem) < shortTitleLimit(stem, minTitleLen)) {
      short.push(file);
    }
  }
  const findings = [];
  for (const [reason, list] of hit) {
    findings.push({
      severity: 'medium',
      rule: 'weak-title',
      message: `${reason}：${list.length} 个条目标题不像内容标题`,
      items: list.map((f) => toFileItem(f)),
    });
  }
  if (short.length) {
    findings.push({
      severity: 'medium',
      rule: 'weak-title',
      message: `标题过短（中文不足 ${minTitleLen} 字 / 纯英文不足 ${Math.max(minTitleLen, 4)} 字符）：${short.length} 个`,
      items: short.map((f) => toFileItem(f)),
    });
  }
  return findings;
}

/**
 * 对单个知识库做完整巡检。
 * @param {object} input
 * @param {string} input.id
 * @param {object} input.info  get_knowledge_base 返回的 KnowledgeBaseInfo（可空）
 * @param {Array}  input.files 根目录（或递归汇总）的文件条目
 * @param {Array}  input.folders 文件夹条目 { folder_id, name, file_number?, folder_number? }
 * @param {boolean} input.recursed 是否已递归子文件夹
 * @param {number} [input.rootFileCount] 根目录直接放置的文件数（实测根目录条目的 parent_folder_id 等于知识库 ID，不能靠"为空"判断）
 * @param {Map}    [input.folderCounts] 递归时每个文件夹的 { files, folders }，用于判空文件夹
 */
function auditKnowledgeBase({
  id, name, info = {}, files = [], folders = [], recursed = false, minTitleLen = 2, rootFileCount, folderCounts,
}) {
  const findings = [];
  const description = (info.description || '').trim();
  if (!description) {
    findings.push({
      severity: 'medium',
      rule: 'empty-description',
      message: '知识库简介为空（公开知识号尤其需要简介）',
      items: [],
    });
  }
  const questions = Array.isArray(info.recommended_questions) ? info.recommended_questions : [];
  if (questions.length === 0) {
    findings.push({
      severity: 'low',
      rule: 'no-recommended-questions',
      message: '未设置推荐问题',
      items: [],
    });
  }
  findings.push(...detectDuplicates(files));
  findings.push(...detectWeakTitles(files, { minTitleLen }));

  // 空文件夹：递归时看实际子项数；未递归时只有文档形状（带 file_number/folder_number）才能判断
  const emptyFolders = folders.filter((f) => {
    const counted = folderCounts && folderCounts.get(f.folder_id);
    if (counted) return counted.files === 0 && counted.folders === 0;
    return (f.file_number !== undefined || f.folder_number !== undefined)
      && Number(f.file_number || 0) === 0 && Number(f.folder_number || 0) === 0;
  });
  if (emptyFolders.length) {
    findings.push({
      severity: 'low',
      rule: 'empty-folder',
      message: `${emptyFolders.length} 个空文件夹`,
      items: emptyFolders.map((f) => ({ folder_id: f.folder_id, name: f.name })),
    });
  }

  // 根目录堆满且没有任何"在用"的子文件夹 → 建议分文件夹
  const loose = rootFileCount === undefined ? files.filter((f) => !f.parent_folder_id).length : rootFileCount;
  if (loose >= 30) {
    const usedFolders = folderCounts
      ? [...folderCounts.values()].filter((c) => c.files > 0 || c.folders > 0).length
      : folders.filter((f) => Number(f.file_number || 0) > 0 || Number(f.folder_number || 0) > 0).length;
    const noUsedFolders = folderCounts ? usedFolders === 0 : (recursed ? usedFolders === 0 : folders.length === 0);
    if (noUsedFolders) {
      findings.push({
        severity: 'low',
        rule: 'root-clutter',
        message: `根目录直接放置了 ${loose} 个条目且没有在用的子文件夹，建议按主题分文件夹`,
        items: [],
      });
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.rule.localeCompare(b.rule));
  return {
    id,
    name: name || info.name || id,
    description,
    recommended_questions: questions.length,
    recursed,
    stats: {
      files: files.length,
      folders: folders.length,
      root_files: loose,
      weak_titles: findings.filter((f) => f.rule === 'weak-title').reduce((n, f) => n + f.items.length, 0),
      duplicates: findings.filter((f) => f.rule.startsWith('duplicate')).reduce((n, f) => n + f.items.length, 0),
    },
    findings,
  };
}

/** 汇总多个知识库的巡检结果。 */
function summarizeAudits(audits, { ignoreRules = [] } = {}) {
  const ignore = new Set(ignoreRules);
  const summary = { knowledge_bases: 0, files: 0, folders: 0, by_severity: { high: 0, medium: 0, low: 0 }, by_rule: {} };
  for (const audit of audits) {
    summary.knowledge_bases += 1;
    summary.files += audit.stats.files;
    summary.folders += audit.stats.folders;
    for (const f of audit.findings) {
      if (ignore.has(f.rule)) continue;
      summary.by_severity[f.severity] += 1;
      summary.by_rule[f.rule] = (summary.by_rule[f.rule] || 0) + 1;
    }
  }
  return summary;
}

function renderAuditMarkdown(report, { ignoreRules = [] } = {}) {
  const ignore = new Set(ignoreRules);
  const lines = [];
  const s = report.summary;
  lines.push(`# 知识库巡检报告`);
  lines.push('');
  lines.push(`- 生成时间：${report.generated_at}`);
  lines.push(`- 范围：${s.knowledge_bases} 个知识库，${s.files} 个条目，${s.folders} 个文件夹（${report.options.recurse ? '含子文件夹' : '仅根目录'}）`);
  lines.push(`- 发现：high ${s.by_severity.high} · medium ${s.by_severity.medium} · low ${s.by_severity.low}`);
  if (report.errors.length) lines.push(`- 未能巡检：${report.errors.length} 个（见文末）`);
  lines.push('');

  const priority = [];
  for (const audit of report.knowledge_bases) {
    lines.push(`## ${audit.name}`);
    lines.push('');
    lines.push(`${audit.stats.files} 个条目 · ${audit.stats.folders} 个文件夹 · 简介${audit.description ? '已填' : '为空'}`);
    const visible = audit.findings.filter((f) => !ignore.has(f.rule));
    if (!visible.length) {
      lines.push('');
      lines.push('未发现问题。');
      lines.push('');
      continue;
    }
    lines.push('');
    lines.push('| 严重度 | 问题 | 条目 |');
    lines.push('| --- | --- | --- |');
    for (const f of visible) {
      const sample = f.items.slice(0, 3).map((i) => i.title || i.name || '').filter(Boolean);
      const more = f.items.length > 3 ? ` 等 ${f.items.length} 个` : '';
      lines.push(`| ${f.severity} | ${f.message} | ${sample.map((t) => `「${t}」`).join('、')}${more} |`);
      if (f.severity === 'high') priority.push(`${audit.name}：${f.message}`);
    }
    lines.push('');
  }

  if (priority.length) {
    lines.push('## 建议优先处理');
    lines.push('');
    for (const p of priority) lines.push(`- ${p}`);
    lines.push('');
  }
  if (report.errors.length) {
    lines.push('## 未能巡检');
    lines.push('');
    for (const e of report.errors) lines.push(`- ${e.id ? `${e.id}：` : ''}${e.message}`);
    lines.push('');
  }
  lines.push('> 本报告只读生成，未修改任何内容。重复判定基于列表接口返回的标题（长标题会被截断为约 40 字），最终是否合并/删除请人工确认。');
  return lines.join('\n');
}

module.exports = {
  SEVERITY_ORDER,
  WEAK_TITLE_PATTERNS,
  normalizeTitle,
  titleStem,
  visibleLength,
  detectDuplicates,
  detectWeakTitles,
  auditKnowledgeBase,
  summarizeAudits,
  renderAuditMarkdown,
};
