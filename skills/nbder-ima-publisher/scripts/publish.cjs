#!/usr/bin/env node
/**
 * IMA 知识号自动发文 — 主脚本
 *
 * 基于 ima-sdk.cjs + ima-logger.cjs，替代原 Python autopost.py。
 *
 * 使用方法:
 *   node publish.cjs                  # 执行今日发文
 *   node publish.cjs --dry-run       # 预览不发布
 *   node publish.cjs --status         # 查看发布状态
 *   node publish.cjs --list-kb        # 列出知识号（获取 kb_id）
 *   node publish.cjs --index 5        # 指定主题索引
 *   node publish.cjs --reset          # 重置状态
 *   node publish.cjs --verbose        # DEBUG 日志
 *   node publish.cjs --config <path>  # 指定配置文件
 *
 * 配置优先级: 环境变量 > publisher-config.json > config.json 的 publisher 段
 */

const fs = require('fs');
const path = require('path');
const { createLogger } = require('../lib/ima-logger.cjs');

// ==================== 日志 ====================

const SKILL_DIR = path.resolve(__dirname, '..');
const LOG_DIR = path.join(SKILL_DIR, 'publisher', 'logs');

const log = createLogger({
  logDir: LOG_DIR,
  filePrefix: 'publisher',
  defaultContext: 'PUBLISHER',
});

// ==================== 配置加载 ====================

function loadConfig(configPath) {
  const defaults = {
    ai: {
      apiBaseUrl: process.env.AI_API_BASE || 'https://apihub.agnes-ai.com/v1',
      apiKey: process.env.AI_API_KEY || process.env.AGNES_API_KEY || '',
      model: process.env.AI_MODEL || 'agnes-2.0-flash',
    },
    kbMap: {},
    topicsFile: path.join(SKILL_DIR, 'publisher', 'topics.json'),
    stateFile: path.join(SKILL_DIR, 'publisher', 'publisher-state.json'),
    scheduleTime: '10:00',
    systemPrompt: '你是一位资深的办公效率和企业数字化领域的专栏作者，擅长写实用、接地气的教程文章。你的文章风格：通俗易懂、干货满满、有具体操作步骤、有真实案例。输出格式为 Markdown，包含标题（#）、小标题（##）、列表、加粗等格式。不要在文章末尾添加免责声明或编者按等额外内容。',
  };

  // 优先级: 显式路径 > publisher-config.json > config.json 的 publisher 段
  let raw = null;

  if (configPath) {
    if (!fs.existsSync(configPath)) {
      log(`配置文件不存在: ${configPath}`, 'ERROR', 'CONFIG');
      process.exit(1);
    }
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    log(`加载显式配置: ${configPath}`, 'DEBUG', 'CONFIG');
  } else if (fs.existsSync(path.join(SKILL_DIR, 'publisher', 'publisher-config.json'))) {
    raw = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'publisher', 'publisher-config.json'), 'utf8'));
    log('加载 publisher-config.json', 'DEBUG', 'CONFIG');
  } else if (fs.existsSync(path.join(SKILL_DIR, 'config.json'))) {
    const mc = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, 'config.json'), 'utf8'));
    raw = mc.publisher || null;
    log('加载 config.json 的 publisher 段', 'DEBUG', 'CONFIG');
  }

  if (!raw) {
    log('未找到配置文件，请从 config.json.example 复制：', 'ERROR', 'CONFIG');
    log(`  cp config.json.example config.json`, 'INFO', 'CONFIG');
    log('然后编辑 publisher.ai.apiKey 和 publisher.kbMap', 'INFO', 'CONFIG');
    process.exit(1);
  }

  // 合并配置：raw 中的空值不覆盖 defaults
  const merged = {
    ...defaults,
    kbMap: raw.kbMap || defaults.kbMap,
    topicsFile: raw.topicsFile ? path.join(SKILL_DIR, raw.topicsFile) : defaults.topicsFile,
    stateFile: raw.stateFile ? path.join(SKILL_DIR, raw.stateFile) : defaults.stateFile,
    scheduleTime: raw.scheduleTime || defaults.scheduleTime,
    systemPrompt: raw.systemPrompt || defaults.systemPrompt,
  };

  // AI 配置：raw 中的非空值优先，空值回退到 defaults（含环境变量）
  merged.ai = { ...defaults.ai };
  if (raw.ai) {
    for (const [k, v] of Object.entries(raw.ai)) {
      if (v !== '' && v !== undefined && v !== null) merged.ai[k] = v;
    }
  }

  return merged;
}

// ==================== 状态管理 ====================
//
// schema v2 状态结构（按 kbId 分桶，各知识库独立游标）：
//   { "schemaVersion": 2, "byKb": { "<kbId>": { last_index, last_date, published: [] } } }
// 兼容旧 v1 结构：{ last_index, last_date, published: [] }

function loadState(stateFile) {
  if (!fs.existsSync(stateFile)) return { schemaVersion: 2, byKb: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (raw && raw.byKb) return raw;
    // 迁移旧 v1 状态（无 byKb）：保留为 legacy，不强行归属某个 kb
    return { schemaVersion: 2, byKb: {}, _legacy: raw };
  } catch {
    return { schemaVersion: 2, byKb: {} };
  }
}

function saveState(stateFile, state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}

function getKbState(state, kbId) {
  if (!state.byKb[kbId]) state.byKb[kbId] = { last_index: -1, last_date: '', published: [] };
  return state.byKb[kbId];
}

// ==================== 选题池解析（v2 层级 → 发文单元） ====================
//
// 将 topics.json 解析为「发文单元」列表，每个单元对应一个知识库：
//   { creatorId, creatorName, instance, kbId, kbName, topics: [{ category, title, prompt }] }
// 其中每个知识库把自己所有 section 的 topics 拍平成有序列表（category=section.name）。
// 兼容旧 v1 结构（顶层 topics[] + config.kbMap 路由）。

function parseUnits(topicsData, config) {
  // v2：层级结构
  if (topicsData.creators) {
    const units = [];
    for (const creator of topicsData.creators) {
      for (const kb of creator.knowledgeBases || []) {
        const flatTopics = [];
        for (const section of kb.sections || []) {
          for (const t of section.topics || []) {
            flatTopics.push({ category: section.name, title: t.title, prompt: t.prompt });
          }
        }
        units.push({
          creatorId: creator.id || '',
          creatorName: creator.name || '',
          instance: creator.instance || '',
          kbId: kb.kbId,
          kbName: kb.kbName,
          scheduleTime: kb.scheduleTime,
          topics: flatTopics,
        });
      }
    }
    return units;
  }

  // v1 兼容：扁平 topics[] + kbMap 路由，按 category 对应的 kb 分组
  const flat = topicsData.topics || [];
  const byKb = new Map();
  for (const t of flat) {
    const entry = config.kbMap[t.category];
    if (!entry || !entry.kbId) {
      log(`跳过未路由分类 '${t.category}'（不在 kbMap 中）`, 'WARN', 'TOPIC');
      continue;
    }
    if (!byKb.has(entry.kbId)) {
      byKb.set(entry.kbId, {
        creatorId: '', creatorName: '', instance: '',
        kbId: entry.kbId, kbName: entry.kbName, topics: [],
      });
    }
    byKb.get(entry.kbId).topics.push(t);
  }
  return [...byKb.values()];
}

// ==================== 选题（单个知识库，独立游标） ====================

function selectTopicForKb(unit, kbState, forceIndex) {
  const today = new Date().toISOString().slice(0, 10);

  if (kbState.last_date === today && forceIndex === undefined) {
    log(`知识库「${unit.kbName}」今天(${today})已发布，跳过`, 'INFO', 'TOPIC');
    return null;
  }

  if (unit.topics.length === 0) {
    log(`知识库「${unit.kbName}」选题池为空，跳过`, 'WARN', 'TOPIC');
    return null;
  }

  const nextIndex = forceIndex !== undefined ? forceIndex : (kbState.last_index + 1) % unit.topics.length;
  const topic = unit.topics[nextIndex];
  if (!topic) {
    log(`索引 ${nextIndex} 超出范围（「${unit.kbName}」共 ${unit.topics.length} 题）`, 'ERROR', 'TOPIC');
    return null;
  }
  log(`选题：「${unit.kbName}」[${topic.category}] ${topic.title} (index=${nextIndex})`, 'INFO', 'TOPIC');
  return { index: nextIndex, topic };
}

// ==================== AI 文章生成（流式 SSE） ====================
//
// 采用 stream:true 逐块接收，避免长文生成触发网关（nginx 504）的上游超时。
// 解析 OpenAI 兼容的 SSE：每行 `data: {json}`，累加 choices[0].delta.content，
// 收到 `data: [DONE]` 结束。用 idleTimeoutMs 防止流中途挂死。

async function generateArticleStream(url, payload, aiConfig, idleTimeoutMs) {
  const controller = new AbortController();
  let idleTimer = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
  };

  resetIdle();
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${aiConfig.apiKey}`,
        'Accept': 'text/event-stream',
      },
      body: payload,
      signal: controller.signal,
    });
  } catch (err) {
    if (idleTimer) clearTimeout(idleTimer);
    if (err.name === 'AbortError') throw new Error(`连接空闲超时（${idleTimeoutMs / 1000}s 无响应）`);
    throw err;
  }

  if (resp.status === 429) {
    if (idleTimer) clearTimeout(idleTimer);
    const e = new Error('rate_limited');
    e.rateLimited = true;
    return e; // 交由外层重试
  }
  if (!resp.ok) {
    if (idleTimer) clearTimeout(idleTimer);
    const text = await resp.text().catch(() => '');
    throw new Error(`API 错误：HTTP ${resp.status} - ${text.substring(0, 200)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let finished = false;

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (data === '[DONE]') { finished = true; return; }
    try {
      const json = JSON.parse(data);
      const delta = json.choices?.[0]?.delta?.content;
      if (delta) content += delta;
      // 兼容个别实现把整段放在 message.content
      const msg = json.choices?.[0]?.message?.content;
      if (msg && !delta) content += msg;
    } catch { /* 忽略非 JSON 行（注释/心跳） */ }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetIdle();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) handleLine(line);
      if (finished) break;
    }
    if (buffer.trim()) handleLine(buffer);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`流式读取空闲超时（${idleTimeoutMs / 1000}s 无新数据）`);
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }

  if (!content) throw new Error('流式响应未解析到任何内容');
  return content;
}

async function generateArticle(topic, aiConfig, systemPrompt) {
  const userPrompt = `请写一篇文章，标题为《${topic.title}》，所属栏目：${topic.category}。\n\n写作要求：\n${topic.prompt}\n\n直接输出 Markdown 正文，开头用 # 标题。`;

  const payload = JSON.stringify({
    model: aiConfig.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.8,
    max_tokens: 4096,
    stream: true,
  });

  const url = `${aiConfig.apiBaseUrl}/chat/completions`;
  // 流式下按「相邻数据块空闲超时」判断卡死，默认 60s 无新数据则中断
  const idleTimeoutMs = aiConfig.streamIdleTimeoutMs || 60000;
  log(`正在调用 AI 生成文章（${aiConfig.model}，流式）...`, 'INFO', 'AI');

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await generateArticleStream(url, payload, aiConfig, idleTimeoutMs);
      if (result && result.rateLimited) {
        const wait = 10 * (attempt + 1);
        log(`API 限流(429)，等待 ${wait}s 后重试...`, 'WARN', 'AI');
        await new Promise(r => setTimeout(r, wait * 1000));
        continue;
      }
      log(`AI 生成完成，文章长度：${result.length} 字符`, 'INFO', 'AI');
      return result;
    } catch (err) {
      if (attempt < 2) {
        log(`生成异常：${err.message}，重试...`, 'WARN', 'AI');
        await new Promise(r => setTimeout(r, 5000));
      } else {
        throw err;
      }
    }
  }
}

// ==================== IMA API 调用（通过 ima-sdk.cjs） ====================

async function getImaClient(instance) {
  const { ImaClient } = require('../lib/ima-sdk.cjs');
  const client = new ImaClient({
    capturedRequestFile: path.join(SKILL_DIR, 'captured-qa-request.json'),
    instancesDir: path.join(SKILL_DIR, 'instances'),
    instance: instance || undefined,
    autoRefresh: true,
    warnOnExpired: false,
  });
  await client.init();
  return client;
}

async function publishToIma(client, title, content, kbId, kbName) {
  log(`发布文章到「${kbName}」...`, 'INFO', 'PUBLISH');
  const result = await client.publishToKnowledgeBase({ title, content, kbId, kbName });
  log(`笔记创建成功，note_id=${result.noteId}`, 'INFO', 'PUBLISH');
  log(`知识库添加结果：${JSON.stringify(result.result).substring(0, 300)}`, 'DEBUG', 'PUBLISH');
  return result.noteId;
}

async function listKnowledgeBases(client) {
  const list = await client.getKnowledgeBaseList({ type: 1004, pageSize: 50 });
  if (list.length > 0) {
    console.log('\n=== 你的知识号列表 ===\n');
    list.forEach((kb, i) => {
      console.log(`  [${i}] ${kb.name} (id=${kb.id}, 订阅=${kb.member_count}, 文档=${kb.doc_count})`);
    });
    console.log(`\n共 ${list.length} 个知识号`);
    console.log('\n将 kb_id 填入 config.json 的 publisher.kbMap 中。');
  } else {
    console.log('未找到知识号，或 token 已过期（请先运行 auto-refresh-cookie.cjs --apply）');
  }
}

// ==================== 前置检查 ====================

function preFlightChecks(config, units) {
  const errors = [];

  // AI API Key
  if (!config.ai.apiKey) {
    errors.push('AI API Key 未配置（ai.apiKey 或环境变量 AI_API_KEY / AGNES_API_KEY）');
  }

  // 发文单元
  if (units.length === 0) {
    errors.push('未解析到任何发文单元，请检查 topics.json（v2 需要 creators[].knowledgeBases[]）');
  }

  // 每个单元必须有 kbId
  units.forEach(u => {
    if (!u.kbId) {
      errors.push(`知识库「${u.kbName || '(未命名)'}」缺少 kbId`);
    }
    if (u.topics.length === 0) {
      log(`警告：知识库「${u.kbName}」选题池为空`, 'WARN', 'CHECK');
    }
  });

  return errors;
}

// ==================== 主流程 ====================

async function main() {
  const args = process.argv.slice(2);

  // 参数解析
  const opts = { config: null, kbFilter: null };
  let dryRun = false, showStatus = false, listKb = false, reset = false, forceIndex = undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--status') showStatus = true;
    else if (a === '--list-kb') listKb = true;
    else if (a === '--reset') reset = true;
    else if (a === '--index' && args[i + 1]) forceIndex = parseInt(args[++i], 10);
    else if (a === '--kb' && args[i + 1]) opts.kbFilter = args[++i];
    else if (a === '--config' && args[i + 1]) opts.config = args[++i];
    else if (a === '--verbose' || a === '-v') log.setVerbose(true);
    else if (a === '-h' || a === '--help') {
      console.log(`IMA 知识号自动发文

用法:
  node publish.cjs [选项]

选项:
  --dry-run       预览不发布（遍历所有知识库各生成一篇）
  --status        查看发布状态（按知识库分组）
  --list-kb       列出知识号
  --reset         重置状态（配合 --kb 只重置指定知识库）
  --kb <kbId>     仅处理指定知识库
  --index <N>     指定主题索引（需配合 --kb）
  --config <path> 指定配置文件
  --verbose, -v   DEBUG 日志
  -h, --help      显示帮助`);
      process.exit(0);
    }
  }

  // 加载配置
  const config = loadConfig(opts.config);

  // 加载选题池并解析发文单元（供多数分支使用）
  function loadUnits() {
    if (!fs.existsSync(config.topicsFile)) {
      log(`选题池文件不存在: ${config.topicsFile}`, 'ERROR', 'MAIN');
      log('请从 topics.example.json 复制并编辑', 'ERROR', 'MAIN');
      process.exit(1);
    }
    const data = JSON.parse(fs.readFileSync(config.topicsFile, 'utf8'));
    let units = parseUnits(data, config);
    if (opts.kbFilter) units = units.filter(u => u.kbId === opts.kbFilter);
    return units;
  }

  // --status: 查看状态（按知识库分组）
  if (showStatus) {
    const state = loadState(config.stateFile);
    const units = loadUnits();
    console.log('\n=== 发布状态（按知识库） ===\n');
    for (const u of units) {
      const ks = state.byKb[u.kbId] || { last_index: -1, last_date: '', published: [] };
      console.log(`📚 ${u.kbName}${u.creatorName ? `（${u.creatorName}）` : ''}`);
      console.log(`   选题池: ${u.topics.length} 题 | 上次索引: ${ks.last_index} | 上次日期: ${ks.last_date || '无'} | 已发布: ${ks.published.length} 篇`);
      ks.published.slice(-3).forEach(p => console.log(`     - ${p.date} | ${p.title}`));
    }
    return;
  }

  // --reset: 重置状态
  if (reset) {
    if (opts.kbFilter) {
      const state = loadState(config.stateFile);
      delete state.byKb[opts.kbFilter];
      saveState(config.stateFile, state);
      log(`知识库 ${opts.kbFilter} 状态已重置`, 'INFO', 'STATE');
    } else {
      saveState(config.stateFile, { schemaVersion: 2, byKb: {} });
      log('全部状态已重置', 'INFO', 'STATE');
    }
    return;
  }

  // --list-kb: 列出知识号
  if (listKb) {
    try {
      const client = await getImaClient();
      await listKnowledgeBases(client);
    } catch (err) {
      log(`获取知识号列表失败: ${err.message}`, 'ERROR', 'LIST-KB');
      console.error('[HINT] token 可能已过期，请先运行 auto-refresh-cookie.cjs --apply');
    }
    return;
  }

  // 正常发文流程
  log('========================================', 'INFO', 'MAIN');
  log('IMA 知识号自动发文系统启动', 'INFO', 'MAIN');
  log('========================================', 'INFO', 'MAIN');

  const units = loadUnits();
  log(`加载发文单元：${units.length} 个知识库`, 'INFO', 'MAIN');

  // 前置检查
  const errors = preFlightChecks(config, units);
  if (errors.length > 0) {
    errors.forEach(e => log(e, 'ERROR', 'CHECK'));
    process.exit(1);
  }

  // --index 仅在明确指定单个知识库（--kb）时才有意义
  if (forceIndex !== undefined && units.length > 1) {
    log('--index 需配合 --kb <kbId> 使用（指定单个知识库），当前有多个知识库，忽略 --index', 'WARN', 'MAIN');
    forceIndex = undefined;
  }

  const state = loadState(config.stateFile);
  const articlesDir = path.join(SKILL_DIR, 'publisher', 'articles');
  if (!fs.existsSync(articlesDir)) fs.mkdirSync(articlesDir, { recursive: true });

  const summary = { published: [], skipped: [], failed: [] };
  const clientCache = new Map(); // instance → client（同一登录态复用）

  // 遍历每个知识库，各自独立选题、生成、发布
  for (const unit of units) {
    const kbState = getKbState(state, unit.kbId);
    const selection = selectTopicForKb(unit, kbState, forceIndex);
    if (!selection) { summary.skipped.push(unit.kbName); continue; }
    const { index, topic } = selection;

    log(`目标知识号：「${unit.kbName}」(index=${index})`, 'INFO', 'TOPIC');

    // AI 生成文章
    let articleContent;
    try {
      articleContent = await generateArticle(topic, config.ai, config.systemPrompt);
    } catch (err) {
      log(`「${unit.kbName}」文章生成失败：${err.message}`, 'ERROR', 'AI');
      summary.failed.push({ kb: unit.kbName, reason: `生成失败: ${err.message}` });
      continue;
    }

    // 保存文章副本
    const safeTitle = topic.title.replace(/[^\w\u4e00-\u9fff]/g, '').substring(0, 30);
    const articleFile = path.join(articlesDir, `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${safeTitle}.md`);
    fs.writeFileSync(articleFile, articleContent, 'utf8');
    log(`文章已保存到本地：${articleFile}`, 'INFO', 'SAVE');

    if (dryRun) {
      console.log(`\n--- [DRY-RUN]「${unit.kbName}」《${topic.title}》预览 ---\n`);
      console.log(articleContent.substring(0, 500) + '...');
      console.log('--- [DRY-RUN] 不发布，不保存状态 ---');
      continue;
    }

    // 发布（按 instance 复用登录态）
    try {
      let client = clientCache.get(unit.instance || '');
      if (!client) {
        client = await getImaClient(unit.instance);
        clientCache.set(unit.instance || '', client);
      }
      const noteId = await publishToIma(client, topic.title, articleContent, unit.kbId, unit.kbName);

      // 更新该知识库的独立游标
      kbState.last_index = index;
      kbState.last_date = new Date().toISOString().slice(0, 10);
      kbState.published.push({
        date: kbState.last_date,
        title: topic.title,
        category: topic.category,
        kb_name: unit.kbName,
        note_id: noteId,
        article_file: articleFile,
      });
      saveState(config.stateFile, state);

      log(`✅ 《${topic.title}》已发布到「${unit.kbName}」（下次索引 ${(index + 1) % unit.topics.length}）`, 'INFO', 'MAIN');
      summary.published.push({ kb: unit.kbName, title: topic.title });
    } catch (err) {
      log(`❌ 「${unit.kbName}」发文失败：${err.message}`, 'ERROR', 'MAIN');
      if (err.code === 600001) {
        log('token 已过期，请运行 auto-refresh-cookie.cjs --apply 或重新登录 IMA', 'ERROR', 'MAIN');
      } else if (err.code === 41) {
        log('登录过期，请在 IMA 客户端重新登录', 'ERROR', 'MAIN');
      }
      summary.failed.push({ kb: unit.kbName, reason: err.message });
    }
  }

  // 汇总
  log('========================================', 'INFO', 'MAIN');
  log(`发文完成：成功 ${summary.published.length}，跳过 ${summary.skipped.length}，失败 ${summary.failed.length}`, 'INFO', 'MAIN');
  summary.failed.forEach(f => log(`  失败 - ${f.kb}: ${f.reason}`, 'WARN', 'MAIN'));
  if (summary.failed.length > 0 && summary.published.length === 0) process.exit(1);
}

main().catch(err => {
  log(`未捕获异常: ${err.message}`, 'ERROR', 'FATAL');
  log(`堆栈: ${err.stack?.substring(0, 500)}`, 'ERROR', 'FATAL');
  process.exit(1);
});
