#!/usr/bin/env node
/**
 * 共享 CLI 小工具：参数解析、输出/落盘、日期、统一错误出口。
 * 风格对齐仓库现有脚本（count-knowledge-bases.cjs / publish.cjs）：
 * stdout = 正常结果，stderr = {"code":-100,"msg":"..."}，失败非 0 退出。
 */

const fs = require('fs');
const path = require('path');

function keyOf(flag) {
  return flag.replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/**
 * spec 示例：
 *   { '--kb': { type: 'string', repeatable: true }, '--days': { type: 'int', default: 7, min: 1 },
 *     '--dry-run': { type: 'boolean' }, '--json': { type: 'boolean', default: false } }
 * 支持 --flag value 与 --flag=value 两种写法。
 */
function parseArgs(argv, spec) {
  const out = {};
  const boolKeys = new Set();
  for (const [flag, def] of Object.entries(spec)) {
    const key = def.key || keyOf(flag);
    if (def.type === 'boolean') {
      boolKeys.add(key);
      out[key] = def.default === true;
    } else if (def.repeatable) {
      out[key] = [];
    } else {
      out[key] = def.default;
    }
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`未知参数：${token}`);
    const eq = token.indexOf('=');
    const name = eq === -1 ? token : token.slice(0, eq);
    const def = spec[name];
    if (!def) throw new Error(`未知参数：${name}（用 --help 查看用法）`);
    const key = def.key || keyOf(name);
    let value;
    if (def.type === 'boolean') {
      value = true;
    } else {
      value = eq === -1 ? argv[i + 1] : token.slice(eq + 1);
      if (value === undefined || (eq === -1 && value.startsWith('--'))) {
        throw new Error(`${name} 缺少参数值`);
      }
      if (eq === -1) i += 1;
      if (def.type === 'int') {
        value = Number(value);
        if (!Number.isInteger(value) || value < (def.min === undefined ? 0 : def.min)) {
          throw new Error(`${name} 需要不小于 ${def.min === undefined ? 0 : def.min} 的整数`);
        }
      }
    }
    if (def.repeatable) out[key].push(value);
    else out[key] = value;
  }
  return out;
}

function ensureDir(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
}

function writeText(file, text) {
  ensureDir(file);
  fs.writeFileSync(file, text, 'utf8');
}

/** 同时落盘 <base>.json 与 <base>.md。 */
function saveReport(base, { json, markdown }) {
  const jsonPath = `${base}.json`;
  const mdPath = `${base}.md`;
  writeText(jsonPath, `${JSON.stringify(json, null, 2)}\n`);
  writeText(mdPath, markdown.endsWith('\n') ? markdown : `${markdown}\n`);
  return { jsonPath, mdPath };
}

function fail(error, stream = process.stderr) {
  const code = typeof error.code === 'number' ? error.code : -100;
  stream.write(JSON.stringify({ code, msg: error.msg || error.message || '未知错误' }));
  process.exitCode = 1;
}

/** 与 nbder-ima-publisher 一致：用 UTC 日期（publish.cjs 的 last_date 即 toISOString().slice(0,10)）。 */
function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  // Date.parse 会把 2026-02-30 滚成 2026-03-02，必须回环比对
  return new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

function addDays(dateStr, delta) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** b - a 的天数（YYYY-MM-DD）。 */
function diffDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

function mdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function truncate(text, max = 60) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** 生成简易 logger：info → stdout（可静默），warn/error → stderr。 */
function makeLogger({ quiet = false, debug = false, stderr = process.stderr, stdout = process.stdout } = {}) {
  return (message, level = 'info') => {
    if (level === 'debug' && !debug) return;
    if (level === 'info' && quiet) return;
    const line = `[${level.toUpperCase()}] ${message}\n`;
    if (level === 'info') stdout.write(line);
    else stderr.write(line);
  };
}

module.exports = {
  parseArgs,
  writeText,
  saveReport,
  ensureDir,
  fail,
  todayUtc,
  isValidDate,
  addDays,
  diffDays,
  mdCell,
  truncate,
  makeLogger,
};
