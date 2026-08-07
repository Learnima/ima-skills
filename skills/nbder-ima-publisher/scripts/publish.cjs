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

function loadState(stateFile) {
  if (!fs.existsSync(stateFile)) return { last_index: -1, last_date: '', published: [] };
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { last_index: -1, last_date: '', published: [] }; }
}

function saveState(stateFile, state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}

// ==================== 选题 ====================

function selectTopic(topics, state, forceIndex) {
  const today = new Date().toISOString().slice(0, 10);

  if (state.last_date === today && forceIndex === undefined) {
    log(`今天(${today})已经发布过文章，跳过执行`, 'INFO', 'TOPIC');
    return null;
  }

  const nextIndex = forceIndex !== undefined ? forceIndex : (state.last_index + 1) % topics.length;
  const topic = topics[nextIndex];
  if (!topic) {
    log(`索引 ${nextIndex} 超出范围（共 ${topics.length} 个主题）`, 'ERROR', 'TOPIC');
    return null;
  }
  log(`选题：[${topic.category}] ${topic.title} (index=${nextIndex})`, 'INFO', 'TOPIC');
  return { index: nextIndex, topic };
}

// ==================== AI 文章生成 ====================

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
  });

  const url = `${aiConfig.apiBaseUrl}/chat/completions`;
  log(`正在调用 AI 生成文章（${aiConfig.model}）...`, 'INFO', 'AI');

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${aiConfig.apiKey}`,
        },
        body: payload,
      });

      if (resp.status === 429) {
        const wait = 10 * (attempt + 1);
        log(`API 限流(429)，等待 ${wait}s 后重试...`, 'WARN', 'AI');
        await new Promise(r => setTimeout(r, wait * 1000));
        continue;
      }

      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`API 错误：HTTP ${resp.status} - ${text.substring(0, 200)}`);
      }

      const result = await resp.json();
      const content = result.choices[0].message.content;
      log(`AI 生成完成，文章长度：${content.length} 字符`, 'INFO', 'AI');
      return content;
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

async function getImaClient() {
  const { ImaClient } = require('../lib/ima-sdk.cjs');
  const client = new ImaClient({
    capturedRequestFile: path.join(SKILL_DIR, 'captured-qa-request.json'),
    instancesDir: path.join(SKILL_DIR, 'instances'),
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

function preFlightChecks(config, topics) {
  const errors = [];

  // AI API Key
  if (!config.ai.apiKey) {
    errors.push('AI API Key 未配置（ai.apiKey 或环境变量 AI_API_KEY / AGNES_API_KEY）');
  }

  // 选题池
  if (topics.length === 0) {
    errors.push('选题池为空，请检查 topics.json');
  }

  // KB_MAP
  const kbMapKeys = Object.keys(config.kbMap);
  if (kbMapKeys.length === 0) {
    errors.push('kbMap 未配置（config.json 的 publisher.kbMap）');
  }

  // 检查 topics 的 category 是否都在 kbMap 中
  const categories = new Set(topics.map(t => t.category));
  const unknown = [...categories].filter(c => !kbMapKeys.includes(c));
  if (unknown.length > 0) {
    log(`警告：以下分类不在 kbMap 中：${unknown.join(', ')}`, 'WARN', 'CHECK');
  }

  return errors;
}

// ==================== 主流程 ====================

async function main() {
  const args = process.argv.slice(2);

  // 参数解析
  const opts = { config: null };
  let dryRun = false, showStatus = false, listKb = false, reset = false, forceIndex = undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--status') showStatus = true;
    else if (a === '--list-kb') listKb = true;
    else if (a === '--reset') reset = true;
    else if (a === '--index' && args[i + 1]) forceIndex = parseInt(args[++i], 10);
    else if (a === '--config' && args[i + 1]) opts.config = args[++i];
    else if (a === '--verbose' || a === '-v') log.setVerbose(true);
    else if (a === '-h' || a === '--help') {
      console.log(`IMA 知识号自动发文

用法:
  node publish.cjs [选项]

选项:
  --dry-run       预览不发布
  --status        查看发布状态
  --list-kb       列出知识号
  --reset         重置状态
  --index <N>     指定主题索引
  --config <path> 指定配置文件
  --verbose, -v   DEBUG 日志
  -h, --help      显示帮助`);
      process.exit(0);
    }
  }

  // 加载配置
  const config = loadConfig(opts.config);

  // --status: 查看状态
  if (showStatus) {
    const state = loadState(config.stateFile);
    console.log('\n=== 发布状态 ===\n');
    console.log(`上次索引: ${state.last_index}`);
    console.log(`上次日期: ${state.last_date || '无'}`);
    console.log(`已发布: ${state.published.length} 篇`);
    if (state.published.length > 0) {
      console.log('\n最近 5 篇:');
      state.published.slice(-5).forEach((p, i) => {
        console.log(`  [${i}] ${p.date} | ${p.title} → ${p.kb_name}`);
      });
    }
    return;
  }

  // --reset: 重置状态
  if (reset) {
    saveState(config.stateFile, { last_index: -1, last_date: '', published: [] });
    log('状态已重置', 'INFO', 'STATE');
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

  // 加载选题池
  if (!fs.existsSync(config.topicsFile)) {
    log(`选题池文件不存在: ${config.topicsFile}`, 'ERROR', 'MAIN');
    log('请从 topics.example.json 复制并编辑', 'ERROR', 'MAIN');
    process.exit(1);
  }
  const topics = JSON.parse(fs.readFileSync(config.topicsFile, 'utf8')).topics;
  log(`加载选题池：${topics.length} 个主题`, 'INFO', 'MAIN');

  // 加载状态
  const state = loadState(config.stateFile);

  // 选题
  const selection = selectTopic(topics, state, forceIndex);
  if (!selection) return;
  const { index, topic } = selection;

  // 前置检查
  const errors = preFlightChecks(config, topics);
  if (errors.length > 0) {
    errors.forEach(e => log(e, 'ERROR', 'CHECK'));
    process.exit(1);
  }

  // 查找知识号路由
  const kbEntry = config.kbMap[topic.category];
  if (!kbEntry || !kbEntry.kbId) {
    log(`未知分类 '${topic.category}'，请检查 config.json 的 publisher.kbMap`, 'ERROR', 'TOPIC');
    log(`可用分类: ${Object.keys(config.kbMap).join(', ')}`, 'INFO', 'TOPIC');
    process.exit(1);
  }
  const { kbId, kbName } = kbEntry;
  log(`目标知识号：「${kbName}」(kb_id=${kbId})`, 'INFO', 'TOPIC');

  // AI 生成文章
  const articleContent = await generateArticle(topic, config.ai, config.systemPrompt);

  // 保存文章副本
  const articlesDir = path.join(SKILL_DIR, 'publisher', 'articles');
  if (!fs.existsSync(articlesDir)) fs.mkdirSync(articlesDir, { recursive: true });
  const safeTitle = topic.title.replace(/[^\w\u4e00-\u9fff]/g, '').substring(0, 30);
  const articleFile = path.join(articlesDir, `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${safeTitle}.md`);
  fs.writeFileSync(articleFile, articleContent, 'utf8');
  log(`文章已保存到本地：${articleFile}`, 'INFO', 'SAVE');

  if (dryRun) {
    console.log('\n--- [DRY-RUN] 文章预览 ---\n');
    console.log(articleContent.substring(0, 500) + '...');
    console.log('\n--- [DRY-RUN] 不发布，不保存状态 ---');
    return;
  }

  // 发布
  try {
    const client = await getImaClient();
    const noteId = await publishToIma(client, topic.title, articleContent, kbId, kbName);

    // 更新状态
    state.last_index = index;
    state.last_date = new Date().toISOString().slice(0, 10);
    state.published.push({
      date: state.last_date,
      title: topic.title,
      category: topic.category,
      kb_name: kbName,
      note_id: noteId,
      article_file: articleFile,
    });
    saveState(config.stateFile, state);

    log(`✅ 发布成功！《${topic.title}》已发布到「${kbName}」`, 'INFO', 'MAIN');
    log(`   已发布文章总数：${state.published.length}`, 'INFO', 'MAIN');
    log(`   下次主题索引：${(index + 1) % topics.length}`, 'INFO', 'MAIN');
  } catch (err) {
    log(`❌ 发文失败：${err.message}`, 'ERROR', 'MAIN');
    if (err.code === 600001) {
      log('token 已过期，请运行 auto-refresh-cookie.cjs --apply 或重新登录 IMA', 'ERROR', 'MAIN');
    } else if (err.code === 41) {
      log('登录过期，请在 IMA 客户端重新登录', 'ERROR', 'MAIN');
    }
    process.exit(1);
  }
}

main().catch(err => {
  log(`未捕获异常: ${err.message}`, 'ERROR', 'FATAL');
  log(`堆栈: ${err.stack?.substring(0, 500)}`, 'ERROR', 'FATAL');
  process.exit(1);
});
