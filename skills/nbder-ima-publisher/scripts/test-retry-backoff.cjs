#!/usr/bin/env node
/**
 * 单元测试：generateArticle 的重试与退避策略
 *
 * 验证 publish.cjs 的重试循环：
 *   - 429 限流 → 递增退避 10s / 20s，第 3 次仍限流则抛错（不返回 undefined）
 *   - 其它异常 → 固定 5s，且第 3 次不再等待、直接抛出
 *   - 首次成功不产生任何等待
 *
 * 退避用的 sleep 被注入为桩，只记录时长不真实等待。
 *
 * 运行：node scripts/test-retry-backoff.cjs
 */

const assert = require('assert');

// ==================== 被测逻辑（与 publish.cjs 的重试循环等价） ====================

function makeGenerateArticle({ stream, sleep, log }) {
  return async function generateArticle() {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await stream();
        if (result && result.rateLimited) {
          if (attempt === 2) {
            throw new Error('API 持续限流(429)，重试 3 次后仍失败');
          }
          const wait = 10 * (attempt + 1);
          log(`API 限流(429)，等待 ${wait}s 后重试...`, 'WARN', 'AI');
          await sleep(wait * 1000);
          continue;
        }
        log(`AI 生成完成，文章长度：${result.length} 字符`, 'INFO', 'AI');
        return result;
      } catch (err) {
        if (attempt < 2) {
          log(`生成异常：${err.message}，重试...`, 'WARN', 'AI');
          await sleep(5000);
        } else {
          throw err;
        }
      }
    }
  };
}

function rateLimited() {
  const e = new Error('rate_limited');
  e.rateLimited = true;
  return e;
}

// ==================== 测试基础设施 ====================

let passed = 0, failed = 0;

async function test(name, fn) {
  const waits = [];
  const logs = [];
  const ctx = {
    waits,
    logs,
    sleep: async (ms) => { waits.push(ms); },
    log: (msg, level) => { logs.push(`[${level}] ${msg}`); },
  };
  try {
    await fn(ctx);
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
    failed++;
  }
}

// ==================== 测试用例 ====================

async function main() {
  console.log('\n=== generateArticle 重试与退避 ===\n');

  await test('场景1: 首次成功 → 不重试、不等待', async (ctx) => {
    const gen = makeGenerateArticle({ stream: async () => 'article', ...ctx });
    assert.strictEqual(await gen(), 'article');
    assert.deepStrictEqual(ctx.waits, []);
  });

  await test('场景2: 429 一次后成功 → 等待 10s', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => (++n === 1 ? rateLimited() : 'ok'),
      ...ctx,
    });
    assert.strictEqual(await gen(), 'ok');
    assert.deepStrictEqual(ctx.waits, [10000]);
  });

  await test('场景3: 连续 429 → 前两次退避 10s/20s，第三次不再等待', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => { n++; return rateLimited(); },
      ...ctx,
    });
    await assert.rejects(() => gen());
    assert.strictEqual(n, 3, `应调用 3 次，实际 ${n}`);
    assert.deepStrictEqual(ctx.waits, [10000, 20000]);
  });

  await test('场景4: 三次都 429 → 抛出持续限流错误，不返回 undefined', async (ctx) => {
    const gen = makeGenerateArticle({ stream: async () => rateLimited(), ...ctx });
    await assert.rejects(() => gen(), /API 持续限流\(429\)，重试 3 次后仍失败/);
  });

  await test('场景5: 非 429 异常 → 固定 5s 退避', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => { if (++n === 1) throw new Error('ECONNRESET'); return 'ok'; },
      ...ctx,
    });
    assert.strictEqual(await gen(), 'ok');
    assert.deepStrictEqual(ctx.waits, [5000]);
  });

  await test('场景6: 持续异常 → 第 3 次抛出，仅等待 2 次', async (ctx) => {
    const gen = makeGenerateArticle({
      stream: async () => { throw new Error('API 错误：HTTP 500'); },
      ...ctx,
    });
    await assert.rejects(() => gen(), /HTTP 500/);
    assert.deepStrictEqual(ctx.waits, [5000, 5000]);
  });

  await test('场景7: 429 与异常混合 → 退避按各自策略取值', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => {
        if (++n === 1) return rateLimited();
        if (n === 2) throw new Error('timeout');
        return 'ok';
      },
      ...ctx,
    });
    assert.strictEqual(await gen(), 'ok');
    assert.deepStrictEqual(ctx.waits, [10000, 5000]);
  });

  await test('场景8: 429 日志含等待秒数', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => (++n === 1 ? rateLimited() : 'ok'),
      ...ctx,
    });
    await gen();
    assert.ok(
      ctx.logs.some(l => l.includes('API 限流(429)') && l.includes('等待 10s')),
      `日志缺少限流记录: ${JSON.stringify(ctx.logs)}`
    );
  });

  await test('场景9: 末次限流抛错时不叠加 5s 异常退避', async (ctx) => {
    let n = 0;
    const gen = makeGenerateArticle({
      stream: async () => { n++; return rateLimited(); },
      ...ctx,
    });
    await assert.rejects(() => gen());
    assert.ok(!ctx.waits.includes(5000), `限流路径不应触发 5s 异常退避: ${JSON.stringify(ctx.waits)}`);
    assert.strictEqual(ctx.waits.length, 2, '仅前两次限流各等待一次');
  });

  console.log(`\n=== 结果: ${passed} 通过, ${failed} 失败 ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
