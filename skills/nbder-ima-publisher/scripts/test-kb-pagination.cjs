#!/usr/bin/env node
/**
 * 单元测试：getKnowledgeBaseList / getAllKnowledgeBases 的 cursor 分页逻辑
 *
 * 覆盖范围：
 *   1. 请求形态——路径走 cookie 鉴权域，请求体为 { params: [{ type, cursor, limit }] }
 *   2. 响应解析——从 results[0] 取 knowledge_base_list / is_end / next_cursor
 *   3. 分页推进——next_cursor 透传到下一次请求，直到 is_end
 *   4. 终止条件——is_end / 空列表 / 无 next_cursor / maxPages 上限
 *
 * 这些结构来自前端逆向并经 scripts/count-kb.cjs 实测验证。
 *
 * 运行：node scripts/test-kb-pagination.cjs
 *
 * 用 Node.js 内置 assert，零依赖；stub 掉 _callApi，不发真实网络请求。
 */

const assert = require('assert');
const { ImaClient } = require('../lib/ima-sdk.cjs');

const KB_PATH = 'knowledge_tab_reader/get_knowledge_base_list';

// ==================== 测试基础设施 ====================

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
    failures.push({ name, err });
    failed++;
  }
}

/**
 * 造一个 stub 过 _callApi 的 client。
 * @param {Array} pages - 每次调用按顺序返回的响应体
 * @returns {{ client: ImaClient, calls: Array<{path: string, body: Object}> }}
 */
function makeClient(pages) {
  const client = new ImaClient();
  const calls = [];
  let i = 0;
  client._callApi = async (path, body) => {
    calls.push({ path, body });
    const page = pages[i];
    i++;
    if (page === undefined) throw new Error(`_callApi 被多调用了一次（第 ${i} 次），已无预设响应`);
    return page;
  };
  return { client, calls };
}

/** 构造一页标准响应 */
function page({ ids = [], isEnd = false, nextCursor = '' } = {}) {
  return {
    code: 0,
    results: [
      {
        type: 1003,
        knowledge_base_list: ids.map(id => ({ id })),
        is_end: isEnd,
        next_cursor: nextCursor,
      },
    ],
  };
}

const idsOf = list => list.map(kb => kb.id);

// ==================== 测试用例 ====================

async function main() {
  console.log('\n=== 知识库列表 cursor 分页测试 ===\n');

  console.log('【组 1】getKnowledgeBaseList 单页请求与解析');

  await test('请求走 cookie 鉴权域路径，体为 { params: [{ type, cursor, limit }] }', async () => {
    const { client, calls } = makeClient([page({ ids: ['a'], isEnd: true })]);
    await client.getKnowledgeBaseList({ type: 1003, cursor: 'C1', limit: 20 });

    assert.strictEqual(calls.length, 1, '应只发一次请求');
    assert.strictEqual(calls[0].path, KB_PATH, `路径应为 ${KB_PATH}`);
    assert.deepStrictEqual(
      calls[0].body,
      { params: [{ type: 1003, cursor: 'C1', limit: 20 }] },
      '请求体形态应与 count-kb.cjs 实测一致'
    );
  });

  await test('默认参数：type=1003, cursor="", limit=50', async () => {
    const { client, calls } = makeClient([page({ isEnd: true })]);
    await client.getKnowledgeBaseList();

    assert.deepStrictEqual(calls[0].body, { params: [{ type: 1003, cursor: '', limit: 50 }] });
  });

  await test('从 results[0] 解析出 list / isEnd / nextCursor', async () => {
    const { client } = makeClient([page({ ids: ['a', 'b'], isEnd: false, nextCursor: 'C2' })]);
    const r = await client.getKnowledgeBaseList({ type: 1003 });

    assert.deepStrictEqual(idsOf(r.list), ['a', 'b']);
    assert.strictEqual(r.isEnd, false);
    assert.strictEqual(r.nextCursor, 'C2');
  });

  await test('results 缺失时降级为空结果，不抛异常', async () => {
    const { client } = makeClient([{ code: 0 }]);
    const r = await client.getKnowledgeBaseList({ type: 1003 });

    assert.deepStrictEqual(r.list, []);
    assert.strictEqual(r.isEnd, false);
    assert.strictEqual(r.nextCursor, '');
  });

  await test('is_end 非严格 true（如 undefined）时 isEnd 为 false', async () => {
    const { client } = makeClient([{ code: 0, results: [{ knowledge_base_list: [{ id: 'a' }] }] }]);
    const r = await client.getKnowledgeBaseList({ type: 1003 });

    assert.strictEqual(r.isEnd, false, 'is_end 缺失不应被当作已结束');
  });

  console.log('\n【组 2】getAllKnowledgeBases 分页推进');

  await test('多页：cursor 逐页透传，结果按顺序拼接', async () => {
    const { client, calls } = makeClient([
      page({ ids: ['a', 'b'], nextCursor: 'C2' }),
      page({ ids: ['c'], nextCursor: 'C3' }),
      page({ ids: ['d'], isEnd: true }),
    ]);
    const list = await client.getAllKnowledgeBases({ type: 1003 });

    assert.strictEqual(calls.length, 3, '应翻 3 页');
    assert.deepStrictEqual(calls.map(c => c.body.params[0].cursor), ['', 'C2', 'C3'], 'cursor 应逐页透传');
    assert.deepStrictEqual(idsOf(list), ['a', 'b', 'c', 'd'], '各页结果应按顺序合并');
  });

  await test('type 与 limit 在翻页过程中保持不变', async () => {
    const { client, calls } = makeClient([
      page({ ids: ['a'], nextCursor: 'C2' }),
      page({ ids: ['b'], isEnd: true }),
    ]);
    await client.getAllKnowledgeBases({ type: 3, limit: 10 });

    calls.forEach((c, i) => {
      assert.strictEqual(c.body.params[0].type, 3, `第 ${i + 1} 次请求 type 应为 3`);
      assert.strictEqual(c.body.params[0].limit, 10, `第 ${i + 1} 次请求 limit 应为 10`);
    });
  });

  await test('单页即 is_end：只发一次请求', async () => {
    const { client, calls } = makeClient([page({ ids: ['a'], isEnd: true })]);
    const list = await client.getAllKnowledgeBases({ type: 1003 });

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(idsOf(list), ['a']);
  });

  console.log('\n【组 3】终止条件');

  await test('is_end=true 时停止，即使 next_cursor 非空', async () => {
    const { client, calls } = makeClient([page({ ids: ['a'], isEnd: true, nextCursor: 'C2' })]);
    const list = await client.getAllKnowledgeBases({ type: 1003 });

    assert.strictEqual(calls.length, 1, 'is_end 优先于 next_cursor');
    assert.deepStrictEqual(idsOf(list), ['a']);
  });

  await test('next_cursor 为空时停止，即使 is_end=false', async () => {
    const { client, calls } = makeClient([page({ ids: ['a'], isEnd: false, nextCursor: '' })]);
    const list = await client.getAllKnowledgeBases({ type: 1003 });

    assert.strictEqual(calls.length, 1, '无 cursor 无法继续翻页，应停止');
    assert.deepStrictEqual(idsOf(list), ['a']);
  });

  await test('空列表时停止，不再翻页', async () => {
    const { client, calls } = makeClient([page({ ids: [], isEnd: false, nextCursor: 'C2' })]);
    const list = await client.getAllKnowledgeBases({ type: 1003 });

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(list, []);
  });

  await test('服务端始终不返回 is_end 时，受 maxPages 限制，不会死循环', async () => {
    const pages = Array.from({ length: 10 }, (_, i) => page({ ids: [`k${i}`], nextCursor: `C${i + 1}` }));
    const { client, calls } = makeClient(pages);
    const list = await client.getAllKnowledgeBases({ type: 1003, maxPages: 3 });

    assert.strictEqual(calls.length, 3, '应在 maxPages 处停下');
    assert.deepStrictEqual(idsOf(list), ['k0', 'k1', 'k2']);
  });

  console.log('\n【组 4】错误传播');

  await test('_callApi 抛错时向上传播，不被吞掉', async () => {
    const client = new ImaClient();
    client._callApi = async () => {
      const err = new Error('业务错误 code=600001: 服务繁忙，请稍后重试');
      err.code = 600001;
      throw err;
    };

    await assert.rejects(
      () => client.getAllKnowledgeBases({ type: 1003 }),
      err => err.code === 600001,
      'token 过期等业务错误应原样抛出，由调用方处理'
    );
  });

  await test('翻页途中出错时抛出，不静默返回半截数据', async () => {
    const client = new ImaClient();
    let n = 0;
    client._callApi = async () => {
      n++;
      if (n === 1) return page({ ids: ['a'], nextCursor: 'C2' });
      throw new Error('第二页失败');
    };

    await assert.rejects(() => client.getAllKnowledgeBases({ type: 1003 }), /第二页失败/);
  });

  // ==================== 汇总 ====================

  console.log(`\n=== 结果: ${passed} 通过, ${failed} 失败 ===\n`);

  if (failures.length > 0) {
    console.log('失败用例:');
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f.name}\n     ${f.err.message}`));
    console.log('');
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(`\n[测试运行异常] ${err.message}`);
  if (err.stack) console.error(err.stack);
  process.exit(1);
});
