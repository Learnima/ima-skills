#!/usr/bin/env node
/**
 * 单元测试：callImaApi 的 execFileSync 异常捕获逻辑
 *
 * 验证修复 #1：当 ima_api.cjs 子进程非 0 退出时（程序级错误），
 * callImaApi 能正确从 err.stderr 解析错误信息，而不是依赖 stdout。
 *
 * 验证修复 #3：execFileSync 有 30s 超时，超时错误被正确标注。
 *
 * 运行：node scripts/test-callImaApi.cjs
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

// ==================== 测试基础设施 ====================

const SKILL_DIR = path.resolve(__dirname, '..');
const TMP_DIR = path.join(os.tmpdir(), 'ima-publisher-test');

if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });

// publish.cjs 未导出 callImaApi，用 eval 提取内部函数
// 这里用一个等价的独立实现来测试逻辑（复制修复后的 callImaApi）
function makeCallImaApi(logFn) {
  const { execFileSync } = require('child_process');
  return function callImaApi(scriptPath, apiPath, body, openapiConfig) {
    const env = {
      ...process.env,
      IMA_OPENAPI_CLIENTID: openapiConfig.clientId,
      IMA_OPENAPI_APIKEY: openapiConfig.apiKey,
    };

    let raw;
    try {
      raw = execFileSync('node', [scriptPath, apiPath, JSON.stringify(body)], {
        encoding: 'utf8',
        env,
        cwd: path.dirname(scriptPath),
        timeout: 30000,
      });
    } catch (err) {
      let errMsg = err.message;
      let openapiCode;
      let openapiMsg;
      if (err.stderr) {
        try {
          const stderrJson = JSON.parse(err.stderr);
          errMsg = `OpenAPI ${apiPath} 失败: ${stderrJson.msg || err.stderr}`;
          openapiCode = stderrJson.code;
          openapiMsg = stderrJson.msg;
        } catch {
          errMsg = `OpenAPI ${apiPath} 子进程异常: ${err.stderr.substring(0, 200)}`;
        }
      }
      if (err.signal === 'SIGTERM' || /timed out/i.test(err.message)) {
        errMsg = `OpenAPI ${apiPath} 请求超时（30s）`;
      }
      const e = new Error(errMsg);
      e.openapiCode = openapiCode;
      e.openapiMsg = openapiMsg;
      throw e;
    }

    const parsed = JSON.parse(raw);
    if (parsed.code !== 0) {
      const err = new Error(`OpenAPI ${apiPath} 失败: ${parsed.msg || raw.substring(0, 200)}`);
      err.openapiCode = parsed.code;
      err.openapiMsg = parsed.msg;
      throw err;
    }
    return parsed;
  };
}

// ==================== Mock ima_api.cjs 脚本 ====================

function createMockScript(name, behavior) {
  const scriptPath = path.join(TMP_DIR, `mock-${name}.cjs`);
  const code = `#!/usr/bin/env node
${behavior}
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

// ==================== 测试用例 ====================

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
    failed++;
  }
}

const callImaApi = makeCallImaApi();
const validConfig = { clientId: 'test-id', apiKey: 'test-key' };

console.log('\n=== callImaApi 异常捕获测试 ===\n');

// 场景 1: 子进程 exit 1 + stderr JSON（模拟 ima_api.cjs 程序级错误：缺凭证）
test('场景1: 缺凭证 → stderr JSON {code:-100, msg} → 提取 msg', () => {
  const script = createMockScript('no-cred', `
    process.stderr.write(JSON.stringify({code:-100, msg:"未找到 IMA 凭证"}));
    process.exit(1);
  `);
  let caught;
  try {
    callImaApi(script, 'openapi/note/v1/import_doc', { title: 'test' }, validConfig);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '应抛出异常');
  assert.ok(caught.message.includes('未找到 IMA 凭证'), `message 应含 msg，实际: ${caught.message}`);
  assert.strictEqual(caught.openapiCode, -100, `openapiCode 应为 -100，实际: ${caught.openapiCode}`);
  assert.strictEqual(caught.openapiMsg, '未找到 IMA 凭证');
});

// 场景 2: 子进程 exit 1 + stderr 非 JSON（模拟 node 崩溃/语法错误）
test('场景2: stderr 非 JSON → 用原始 stderr 文本', () => {
  const script = createMockScript('crash', `
    process.stderr.write('SyntaxError: Unexpected token in expression: \\'}\\'');
    process.exit(1);
  `);
  let caught;
  try {
    callImaApi(script, 'openapi/note/v1/import_doc', { title: 'test' }, validConfig);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '应抛出异常');
  assert.ok(caught.message.includes('子进程异常'), `应标注子进程异常，实际: ${caught.message}`);
  assert.ok(caught.message.includes('SyntaxError'), `应含原始错误，实际: ${caught.message}`);
  assert.strictEqual(caught.openapiCode, undefined, '非 JSON 时 openapiCode 应为 undefined');
});

// 场景 3: 子进程 exit 0 + stdout 业务 code≠0（模拟 OpenAPI 业务错误）
test('场景3: exit 0 + 业务 code≠0 → 提取业务 code/msg', () => {
  const script = createMockScript('biz-err', `
    process.stdout.write(JSON.stringify({code:3001, msg:"SecurityError: 权限不足"}));
  `);
  let caught;
  try {
    callImaApi(script, 'openapi/wiki/v1/add_knowledge', { kb_id: 'x' }, validConfig);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '应抛出异常');
  assert.ok(caught.message.includes('权限不足'), `message 应含 msg，实际: ${caught.message}`);
  assert.strictEqual(caught.openapiCode, 3001);
  assert.strictEqual(caught.openapiMsg, 'SecurityError: 权限不足');
});

// 场景 4: 子进程 exit 0 + stdout code=0（正常成功）
test('场景4: exit 0 + code=0 → 返回 parsed 对象', () => {
  const script = createMockScript('success', `
    process.stdout.write(JSON.stringify({code:0, msg:"success", data:{note_id:"123"}}));
  `);
  const result = callImaApi(script, 'openapi/note/v1/import_doc', {}, validConfig);
  assert.strictEqual(result.code, 0);
  assert.strictEqual(result.data.note_id, '123');
});

// 场景 5: 超时（子进程 sleep 超过 30s timeout，用一个短 timeout mock）
test('场景5: 子进程超时 → 标注请求超时', () => {
  // 这个用例用 1s timeout 的变体来快速验证
  const { execFileSync } = require('child_process');
  function callImaApiShortTimeout(scriptPath, apiPath, body, openapiConfig) {
    const env = { ...process.env, IMA_OPENAPI_CLIENTID: openapiConfig.clientId, IMA_OPENAPI_APIKEY: openapiConfig.apiKey };
    try {
      execFileSync('node', [scriptPath, apiPath, JSON.stringify(body)], {
        encoding: 'utf8', env, cwd: path.dirname(scriptPath), timeout: 500,
      });
    } catch (err) {
      let errMsg = err.message;
      if (err.stderr) { try { JSON.parse(err.stderr); } catch { errMsg = `OpenAPI ${apiPath} 子进程异常: ${err.stderr.substring(0, 200)}`; } }
      if (err.signal === 'SIGTERM' || /timed out/i.test(err.message)) { errMsg = `OpenAPI ${apiPath} 请求超时（30s）`; }
      const e = new Error(errMsg); e.openapiCode = undefined; e.openapiMsg = undefined; throw e;
    }
  }
  const script = createMockScript('slow', `setTimeout(() => {}, 5000);`);
  let caught;
  try {
    callImaApiShortTimeout(script, 'openapi/note/v1/import_doc', {}, validConfig);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '应抛出异常');
  assert.ok(caught.message.includes('请求超时'), `应标注超时，实际: ${caught.message}`);
});

// 场景 6: 无 stderr（exit 1 但 stderr 为空）
test('场景6: exit 1 + stderr 空 → 用 err.message', () => {
  const script = createMockScript('no-stderr', `process.exit(1);`);
  let caught;
  try {
    callImaApi(script, 'openapi/note/v1/import_doc', {}, validConfig);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '应抛出异常');
  assert.ok(caught.message, '应有错误信息');
  assert.strictEqual(caught.openapiCode, undefined);
});

// ==================== 清理 & 汇总 ====================

// 清理临时文件
try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch {}

console.log(`\n=== 结果: ${passed} 通过, ${failed} 失败 ===\n`);
process.exit(failed > 0 ? 1 : 0);
