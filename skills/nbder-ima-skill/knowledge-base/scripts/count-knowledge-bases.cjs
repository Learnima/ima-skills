#!/usr/bin/env node

const path = require('path');
const { imaApi, ERR_PROGRAMMATIC } = require(path.join(__dirname, '..', '..', 'ima_api.cjs'));

const API_PATH = 'openapi/wiki/v1/search_knowledge_base';
const PAGE_LIMIT = 20;
const MAX_PAGES = 10000;

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--profile') {
      const profile = args[index + 1];
      if (!profile || profile.startsWith('--')) {
        throw new Error('--profile 缺少 profile 名称');
      }
      options.profile = profile;
      index += 1;
    } else if (args[index] === '--debug') {
      options.debug = true;
    } else {
      throw new Error(`未知参数：${args[index]}`);
    }
  }
  return options;
}

async function countKnowledgeBases(options = {}, request = imaApi) {
  let cursor = '';
  let count = 0;
  let pages = 0;
  const seenCursors = new Set();

  while (pages < MAX_PAGES) {
    const responseText = await request(API_PATH, {
      query: '',
      cursor,
      limit: PAGE_LIMIT,
    }, options);

    let response;
    try {
      response = JSON.parse(responseText || '{}');
    } catch {
      throw new Error('IMA API 返回了无法解析的响应');
    }

    if (response.code !== 0) {
      throw new Error(response.msg || `IMA API 请求失败（code=${response.code}）`);
    }

    const data = response.data || {};
    count += Array.isArray(data.info_list) ? data.info_list.length : 0;
    pages += 1;

    if (data.is_end) return { count, pages };

    const nextCursor = data.next_cursor;
    if (!nextCursor) throw new Error('分页响应缺少 next_cursor');
    if (seenCursors.has(nextCursor)) throw new Error('分页游标重复，已终止以避免无限循环');
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw new Error(`分页超过安全上限（${MAX_PAGES} 页）`);
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = await countKnowledgeBases(options);
    process.stdout.write(JSON.stringify({ code: 0, msg: 'success', data: result }));
  } catch (error) {
    process.stderr.write(JSON.stringify({
      code: typeof error.code === 'number' ? error.code : ERR_PROGRAMMATIC,
      msg: error.msg || error.message || '未知错误',
    }));
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { countKnowledgeBases, parseArgs };
