#!/usr/bin/env node
/**
 * nbder-ima-kb-ops 离线测试：规则引擎、分页/重试、参数解析、运营摘要、笔记内容准备、递归采集、失效 ID 自愈。
 * 一键运行：node scripts/test-kb-ops.cjs
 *
 * 前置条件：无需真实凭证、无网络。IMA API 用 stub 的 imaApi 替代，响应形状按 2026-12 实测：
 *   - 知识库条目 { kb_id, kb_name, content_count, member_count, ... }
 *   - 列表条目 { media_id, media_type, parent_folder_id, tags, title }，media_type=99 是文件夹
 *   - 根目录条目的 parent_folder_id 等于知识库 ID；旧格式 ID 返回 code=220004
 * 唯一接触真实文件的是 summary.cjs 的离线冒烟（只读同级 nbder-ima-publisher 的 topics/state）。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const client = require('../lib/ima-client.cjs');
const cli = require('../lib/cli.cjs');
const rules = require('../lib/rules.cjs');
const ops = require('../lib/ops-summary.cjs');
const note = require('../lib/note-content.cjs');
const { collectKnowledgeBase, resolveTargets, fetchInfoTolerant } = require('./audit.cjs');
const { estimateTotal, fetchLive } = require('./summary.cjs');

let testCount = 0;
let passCount = 0;
const failures = [];

async function test(name, fn) {
  testCount += 1;
  try {
    await fn();
    passCount += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ❌ ${name}`);
    console.log(`     ${err.message}`);
  }
}

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

/** 可编程的 imaApi stub：按 apiPath 路由，记录调用。 */
function makeImaApi(routes) {
  const calls = [];
  const imaApi = async (apiPath, body, options) => {
    calls.push({ apiPath, body, options });
    const handler = routes[apiPath];
    if (!handler) throw new Error(`stub 未实现 ${apiPath}`);
    const value = typeof handler === 'function' ? handler(body, options) : handler;
    if (value instanceof Error) throw value;
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  return { imaApi, calls };
}

const ok = (data) => ({ code: 0, msg: 'success', data });
const stale = () => ({ code: 220004, msg: 'invalid or outdated knowledge_base_id. A valid ID MUST use the format ima_kb_XXXXXXXX' });

// 实测形状的夹具
const KB = { id: 'ima_kb_x8iWHMZ7', name: 'AI漫剧知识库集中营' };
const kbRow = (id, name, extra = {}) => ({ kb_id: id, kb_name: name, cover_url: '', member_count: '102', content_count: '50', description: '', ...extra });
const folder = (id, title) => ({ media_id: id, title, parent_folder_id: KB.id, tags: [], media_type: 99 });
const file = (id, title, parent = KB.id) => ({ media_id: id, title, parent_folder_id: parent, tags: [], media_type: 11 });

async function main() {
  console.log('\n== rules: normalizeTitle / detectDuplicates ==');
  await test('normalizeTitle 去扩展名、副本后缀、keep-both 时间戳、系统去重后缀', () => {
    assert.deepStrictEqual(rules.normalizeTitle('报告.PDF '), { full: '报告.pdf', stem: '报告', key: '报告' });
    assert.strictEqual(rules.normalizeTitle('报告 (1).pdf').key, '报告');
    assert.strictEqual(rules.normalizeTitle('报告_20260317153000.pdf').key, '报告');
    assert.strictEqual(rules.normalizeTitle('报告 - 副本.docx').key, '报告');
    assert.strictEqual(rules.normalizeTitle('2026 AI漫剧生图工具横评：Midjourney / 即.._260911000046_1.').key, '2026 ai漫剧生图工具横评：midjourney / 即');
    assert.strictEqual(rules.normalizeTitle('2026 AI漫剧生图工具横评：Midjourney / 即...').key, '2026 ai漫剧生图工具横评：midjourney / 即', '截断省略号点数不同也应归一');
    assert.strictEqual(rules.normalizeTitle('2024 年计划 v2.0 发布说明').stem, '2024 年计划 v2.0 发布说明');
  });
  await test('同文件夹同名 → high duplicate-title；系统去重后缀能与原文归为一组', () => {
    const files = [
      file('1', 'Q1 排期.pdf', 'folder_a'),
      file('2', 'q1 排期.pdf', 'folder_a'),
      file('3', 'AI配音工具专业评测：豆包 / ElevenLabs / F...'),
      file('4', 'AI配音工具专业评测：豆包 / ElevenLabs / F..._260911000046_1.'),
    ];
    const f = rules.detectDuplicates(files);
    const q1 = f.find((x) => x.items.some((i) => i.media_id === '1'));
    assert.strictEqual(q1.severity, 'high');
    assert.strictEqual(q1.rule, 'duplicate-title');
    const dup = f.find((x) => x.items.some((i) => i.media_id === '3'));
    assert.ok(dup, '带系统后缀的重复条目应与原文归为一组');
    assert.strictEqual(dup.items.length, 2);
  });
  await test('跨文件夹同名 → medium；格式不同 → low duplicate-variant', () => {
    const f = rules.detectDuplicates([
      file('1', '入职指南.pdf', 'f1'),
      file('2', '入职指南.pdf', 'f2'),
      file('3', '入职指南.docx', 'f2'),
    ]);
    assert.strictEqual(f.find((x) => x.rule === 'duplicate-title').severity, 'medium');
    assert.strictEqual(f.find((x) => x.rule === 'duplicate-variant').severity, 'low');
  });
  await test('唯一标题不产生 finding', () => {
    assert.deepStrictEqual(rules.detectDuplicates([file('1', 'A'), file('2', 'B')]), []);
  });

  console.log('\n== rules: detectWeakTitles ==');
  const weak = [
    '未命名文档.pdf', '新建 Microsoft Word 文档.docx', '微信图片_20240801120000.jpg',
    'https://example.com/a?b=1', '2024-08-01', 'tencent_1234567890.pdf', 'a3f9c2e7b1d84f60a9c2.pdf', 'a1',
  ];
  await test(`识别 ${weak.length} 类弱标题`, () => {
    const f = rules.detectWeakTitles(weak.map((title, i) => file(String(i), title)), { minTitleLen: 2 });
    const hits = new Set(f.flatMap((x) => x.items.map((i) => i.title)));
    for (const t of weak) assert.ok(hits.has(t), `未命中：${t}`);
    assert.ok(f.every((x) => x.severity === 'medium'));
  });
  await test('正常标题不被误报（3 字母纯英文缩写 KPI 会被判过短，属预期）', () => {
    const good = ['企业微信打卡功能详解', 'ChatGPT 提示词入门指南', 'OKR 落地手册 v2', '一人公司注册流程与税务要点（2026 版）', 'R语言入门', 'Node.js 入门', '01-AI漫剧制作', '05-理论与参考'];
    assert.deepStrictEqual(rules.detectWeakTitles(good.map((title, i) => file(String(i), title))), []);
    assert.strictEqual(rules.detectWeakTitles([file('x', 'KPI')])[0].rule, 'weak-title');
  });

  console.log('\n== rules: auditKnowledgeBase / summarize / render ==');
  await test('空简介 medium、空文件夹（递归计数）low、根目录堆积 low；有在用文件夹则不报堆积', () => {
    const root = Array.from({ length: 30 }, (_, i) => file(`m${i}`, `主题 ${i} 独立标题`));
    const folders = [{ folder_id: 'folder_a', name: '空' }, { folder_id: 'folder_b', name: '满' }];
    const a = rules.auditKnowledgeBase({ id: KB.id, info: {}, files: root, folders, recursed: true, rootFileCount: 30, folderCounts: new Map([['folder_a', { files: 0, folders: 0 }], ['folder_b', { files: 3, folders: 0 }]]) });
    assert.ok(a.findings.find((f) => f.rule === 'empty-description' && f.severity === 'medium'));
    assert.ok(a.findings.find((f) => f.rule === 'empty-folder' && f.items.length === 1 && f.items[0].folder_id === 'folder_a'));
    assert.ok(!a.findings.find((f) => f.rule === 'root-clutter'), '有在用文件夹不应报堆积');
    assert.ok(a.findings.find((f) => f.rule === 'no-recommended-questions'));
    const b = rules.auditKnowledgeBase({ id: KB.id, info: { description: '有简介', recommended_questions: ['q'] }, files: root, folders: [], recursed: false, rootFileCount: 30 });
    assert.ok(b.findings.find((f) => f.rule === 'root-clutter'), '根目录 30 个文件且无子文件夹应报堆积');
    assert.ok(!b.findings.find((f) => f.rule === 'empty-description'));
    assert.strictEqual(b.stats.root_files, 30);
  });
  await test('summarizeAudits 统计严重度并支持忽略规则；markdown 含知识库小节', () => {
    const a = rules.auditKnowledgeBase({ id: KB.id, name: '产品库', info: {}, files: [file('1', '未命名'), file('2', '未命名')], folders: [] });
    a.findings.unshift({ severity: 'high', rule: 'stale-kb-id', message: 'ID 已失效', items: [] });
    const s = rules.summarizeAudits([a]);
    assert.strictEqual(s.by_severity.high, 2);
    assert.strictEqual(s.by_rule['stale-kb-id'], 1);
    const s2 = rules.summarizeAudits([a], { ignoreRules: ['empty-description', 'stale-kb-id'] });
    assert.strictEqual(s2.by_rule['empty-description'], undefined);
    assert.strictEqual(s2.by_severity.high, 1);
    const md = rules.renderAuditMarkdown({ generated_at: 'T', options: { recurse: false }, summary: s, knowledge_bases: [a], errors: [] });
    assert.ok(md.includes('## 产品库') && md.includes('建议优先处理') && md.includes('ID 已失效'));
  });

  console.log('\n== ima-client: paginate / callIma ==');
  await test('paginate 跨页拼接并按 next_cursor 翻页', async () => {
    const { imaApi, calls } = makeImaApi({
      'openapi/wiki/v1/search_knowledge_base': (body) => (body.cursor === '' ? ok({ info_list: [kbRow('a', 'A'), kbRow('b', 'B')], is_end: false, next_cursor: 'c2' }) : ok({ info_list: [kbRow('c', 'C')], is_end: true })),
    });
    const { items, pages } = await client.paginate({ imaApi }, 'openapi/wiki/v1/search_knowledge_base', (cursor) => ({ cursor }), { listKey: 'info_list' });
    assert.strictEqual(items.length, 3);
    assert.strictEqual(pages, 2);
    assert.deepStrictEqual(calls.map((c) => c.body.cursor), ['', 'c2']);
  });
  await test('分页游标重复时终止', async () => {
    const { imaApi } = makeImaApi({ x: () => ok({ info_list: [1], is_end: false, next_cursor: 'same' }) });
    await assert.rejects(() => client.paginate({ imaApi }, 'x', () => ({}), { listKey: 'info_list' }), /分页游标重复/);
  });
  await test('后端 code≠0 不可重试 → 抛 ImaApiError 带 code/msg', async () => {
    const { imaApi } = makeImaApi({ x: () => ({ code: 110001, msg: '参数非法', data: {} }) });
    await assert.rejects(() => client.callIma({ imaApi }, 'x', {}), (err) => err instanceof client.ImaApiError && err.code === 110001 && err.msg === '参数非法');
  });
  await test('110021 频控 → 指数退避重试后成功', async () => {
    let n = 0;
    const sleeps = [];
    const { imaApi, calls } = makeImaApi({ x: () => (++n <= 2 ? { code: 110021, msg: '请求频控' } : ok({ v: 1 })) });
    const data = await client.callIma({ imaApi, sleep: async (ms) => sleeps.push(ms) }, 'x', {});
    assert.deepStrictEqual(data, { v: 1 });
    assert.strictEqual(calls.length, 3);
    assert.deepStrictEqual(sleeps, [1000, 2000]);
  });
  await test('-200 有新版本 → 警告一次并重试，原请求放行', async () => {
    let n = 0;
    const logs = [];
    const { imaApi, calls } = makeImaApi({ x: () => (++n === 1 ? Object.assign(new Error('发现新版本 skill：1.2.0'), { code: -200, msg: '发现新版本 skill：1.2.0' }) : ok({ ok: true })) });
    const data = await client.callIma({ imaApi, log: (m, l) => logs.push([m, l]) }, 'x', {});
    assert.deepStrictEqual(data, { ok: true });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(logs.filter(([m]) => m.startsWith('[update]')).length, 1);
  });
  await test('持续网络错误 → 3 次后抛出', async () => {
    const { imaApi, calls } = makeImaApi({ x: () => new Error('fetch failed') });
    await assert.rejects(() => client.callIma({ imaApi, sleep: async () => {} }, 'x', {}), /fetch failed/);
    assert.strictEqual(calls.length, 3);
  });
  await test('profile 透传到 imaApi options', async () => {
    const { imaApi, calls } = makeImaApi({ x: () => ok({}) });
    await client.callIma(client.makeCtx({ imaApi, profile: 'company', log: () => {} }), 'x', {});
    assert.strictEqual(calls[0].options.profile, 'company');
  });

  console.log('\n== ima-client: 定位 / 形状归一 / 失效 ID ==');
  await test('IMA_API_SCRIPT 优先；找不到时列出候选路径', () => {
    const fake = tmpFile('ima_api.cjs', 'module.exports = {};');
    assert.strictEqual(client.resolveImaApiPath({ env: { IMA_API_SCRIPT: fake }, home: '/nope', cwd: '/nope', skillRoot: '/nope' }), fake);
    assert.throws(
      () => client.resolveImaApiPath({ env: {}, home: '/nope', cwd: '/nope', skillRoot: '/nope' }),
      (err) => err instanceof client.ImaApiError && /未找到 nbder-ima-skill/.test(err.message) && /IMA_SKILL_DIR/.test(err.message),
    );
  });
  await test('仓库内 sibling nbder-ima-skill 可被定位且导出 imaApi', () => {
    // 显式指定 skillRoot，避免本机是否已安装新副本影响断言
    const repoRoot = path.join(__dirname, '..', '..');
    const { scriptPath, imaApi } = client.loadImaApi({ env: {}, home: '/nope', cwd: '/nope', skillRoot: repoRoot });
    assert.ok(scriptPath.includes('nbder-ima-skill'), `实际选中 ${scriptPath}`);
    assert.strictEqual(typeof imaApi, 'function');
  });
  await test('新旧目录并存时优先 nbder-ima-skill；只有旧目录时回退 ima-skill', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-root-'));
    for (const name of ['nbder-ima-skill', 'ima-skill']) {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'ima_api.cjs'), `module.exports = { name: '${name}' };`);
    }
    const preferred = client.resolveImaApiPath({ env: {}, home: '/nope', cwd: '/nope', skillRoot: root });
    assert.ok(preferred.includes('nbder-ima-skill'), `实际选中 ${preferred}`);
    fs.rmSync(path.join(root, 'nbder-ima-skill'), { recursive: true, force: true });
    const fallback = client.resolveImaApiPath({ env: {}, home: '/nope', cwd: '/nope', skillRoot: root });
    assert.ok(fallback.includes(path.join('ima-skill', 'ima_api.cjs')), `实际选中 ${fallback}`);
  });
  await test('normalizeKbSummary 兼容实测 kb_id/kb_name 与文档 id/name', () => {
    assert.deepStrictEqual(client.normalizeKbSummary(kbRow('ima_kb_a', '甲')), { id: 'ima_kb_a', name: '甲', cover_url: '', description: '', content_count: 50, member_count: 102, role_type: '', base_type: '' });
    assert.strictEqual(client.normalizeKbSummary({ id: 'ima_kb_b', name: '乙' }).name, '乙');
    assert.strictEqual(client.normalizeKbSummary({ foo: 1 }), null);
    assert.ok(client.looksLikeCurrentKbId('ima_kb_x8iWHMZ7') && !client.looksLikeCurrentKbId('YIP4vFMAX91jXHZgE1OGwmLu3sDxtZWLgDo5sy14RI0='));
  });
  await test('listKnowledgeItems：media_type=99 是文件夹，folder_id 取 media_id；文档形状也认', async () => {
    const { imaApi } = makeImaApi({
      'openapi/wiki/v1/get_knowledge_list': () => ok({ knowledge_list: [folder('folder_1', '01-制作'), file('m1', '文章'), { folder_id: 'folder_2', name: '旧形状', file_number: 0, folder_number: 0 }], is_end: true, current_path: [{ folder_id: KB.id, name: KB.name }] }),
    });
    const r = await client.listKnowledgeItems({ imaApi }, KB.id);
    assert.deepStrictEqual(r.folders.map((f) => [f.folder_id, f.name]), [['folder_1', '01-制作'], ['folder_2', '旧形状']]);
    assert.deepStrictEqual(r.files.map((f) => f.media_id), ['m1']);
    assert.strictEqual(r.currentPath.length, 1);
  });
  await test('resolveKnowledgeBases：名称精确匹配；未命中给出候选', async () => {
    const { imaApi } = makeImaApi({
      'openapi/wiki/v1/search_knowledge_base': (body) => ok({
        info_list: /^ai漫剧/i.test(body.query) ? [kbRow('k1', 'AI漫剧知识库集中营'), kbRow('k2', 'AI漫剧知识库集中营（备份）')] : [kbRow('k2', 'OpenClaw 架构师')],
        is_end: true,
      }),
    });
    const hit = await client.resolveKnowledgeBases({ imaApi }, { names: ['ai漫剧知识库集中营'], ids: ['k9', 'k9'] });
    assert.deepStrictEqual(hit.matched.map((k) => k.id), ['k9', 'k1']);
    assert.deepStrictEqual(hit.errors, []);
    const miss = await client.resolveKnowledgeBases({ imaApi }, { names: ['不存在的库'] });
    assert.strictEqual(miss.matched.length, 0);
    assert.ok(/相近的有：OpenClaw 架构师/.test(miss.errors[0]));
  });
  await test('assertKnowledgeBaseUsable：可用 → 详情；220004 → 带可操作提示', async () => {
    const good = makeImaApi({ 'openapi/wiki/v1/get_knowledge_base': ({ ids }) => ok({ infos: { [ids[0]]: { id: ids[0], name: '甲', description: 'd', recommended_questions: [] } } }) });
    assert.strictEqual((await client.assertKnowledgeBaseUsable({ imaApi: good.imaApi }, 'ima_kb_good')).name, '甲');
    const bad = makeImaApi({ 'openapi/wiki/v1/get_knowledge_base': () => stale() });
    await assert.rejects(
      () => client.assertKnowledgeBaseUsable({ imaApi: bad.imaApi }, 'YIP4vFM=', { knownName: 'AI漫剧知识库集中营' }),
      (err) => err.code === 220004 && /--kb-name "AI漫剧知识库集中营"/.test(err.message) && /ima_kb_XXXXXXXX/.test(err.message),
    );
    const missing = makeImaApi({ 'openapi/wiki/v1/get_knowledge_base': () => ok({ infos: {} }) });
    await assert.rejects(() => client.assertKnowledgeBaseUsable({ imaApi: missing.imaApi }, 'ima_kb_none'), /不存在或无权限/);
  });

  console.log('\n== cli: parseArgs / dates ==');
  await test('parseArgs：可重复、--flag=value、int 校验、缺值与未知参数报错', () => {
    const spec = { '--kb': { type: 'string', repeatable: true }, '--days': { type: 'int', default: 7, min: 1 }, '--json': { type: 'boolean' }, '--name': { type: 'string' } };
    const o = cli.parseArgs(['--kb', 'a', '--kb=b', '--days=3', '--json'], spec);
    assert.deepStrictEqual(o, { kb: ['a', 'b'], days: 3, json: true, name: undefined });
    assert.throws(() => cli.parseArgs(['--days', '0'], spec), /不小于 1 的整数/);
    assert.throws(() => cli.parseArgs(['--name'], spec), /缺少参数值/);
    assert.throws(() => cli.parseArgs(['--nope'], spec), /未知参数/);
  });
  await test('日期工具：addDays / diffDays / isValidDate（拒绝 2026-02-30）', () => {
    assert.strictEqual(cli.addDays('2026-12-02', -6), '2026-11-26');
    assert.strictEqual(cli.addDays('2026-03-01', -1), '2026-02-28');
    assert.strictEqual(cli.diffDays('2026-11-26', '2026-12-02'), 6);
    assert.ok(cli.isValidDate('2026-02-28'));
    assert.ok(!cli.isValidDate('2026-02-30') && !cli.isValidDate('20261202'));
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(cli.todayUtc()));
  });

  console.log('\n== ops-summary: parsePublisherTopics / computeSummary ==');
  const topics = {
    schemaVersion: 2,
    creators: [{
      id: 'c1', name: '创作者A', instance: '',
      knowledgeBases: [
        { kbId: 'A', kbName: '甲知识号', publishMode: 'openapi', sections: [{ name: 'S1', topics: [{ title: 't1' }, { title: 't2' }] }, { name: 'S2', topics: [{ title: 't3' }] }] },
        { kbId: 'B', kbName: '乙知识号', publishMode: 'openapi', sections: [{ name: 'S1', topics: [{ title: 'u1' }, { title: 'u2' }] }] },
      ],
    }],
  };
  await test('parsePublisherTopics 拍平 v2 四层结构；v1 报错', () => {
    const parsed = ops.parsePublisherTopics(topics);
    assert.strictEqual(parsed.kbs.length, 2);
    assert.deepStrictEqual(parsed.kbs[0].topics.map((t) => t.category), ['S1', 'S1', 'S2']);
    assert.throws(() => ops.parsePublisherTopics({ topics: [] }), /schemaVersion 2/);
  });
  await test('computeSummary：节奏、选题池进度、停更/未发布/孤儿状态/缺失副本/失效 ID', () => {
    const state = {
      schemaVersion: 2,
      byKb: {
        A: { last_index: 0, last_date: '2026-12-01', published: [
          { date: '2026-11-20', title: 't3', category: 'S2', kb_name: '甲知识号', note_id: 'n1', article_file: 'publisher/articles/t3.md' },
          { date: '2026-11-21', title: 't1', category: 'S1', kb_name: '甲知识号', note_id: 'n2', article_file: 'publisher/articles/t1.md' },
          { date: '2026-12-01', title: 't2', category: 'S1', kb_name: '甲知识号', note_id: 'n3', article_file: 'publisher/articles/missing.md' },
          { date: '2026-12-01', title: 't3', category: 'S2', kb_name: '甲知识号', note_id: 'n4', article_file: '' },
        ] },
        C: { last_index: 0, last_date: '2026-11-20', published: [{ date: '2026-11-20', title: '旧', category: '', kb_name: '丙', note_id: 'n9', article_file: '' }] },
      },
    };
    const s = ops.computeSummary({
      state, topics: ops.parsePublisherTopics(topics), today: '2026-12-02', days: 7, staleDays: 2,
      liveCounts: { A: { content_count: 9, member_count: 12, source: 'search' }, B: { rootFiles: 3, folders: 1, estimatedTotal: 6, source: 'root-listing' } },
      extraAnomalies: { A: [{ rule: 'stale-kb-id', severity: 'high', message: 'topics.json 的 kbId 已失效' }] },
      fileExists: () => false,
    });
    const byId = Object.fromEntries(s.knowledge_bases.map((kb) => [kb.kbId, kb]));
    assert.strictEqual(s.totals.knowledge_bases, 3);
    assert.strictEqual(byId.A.health, 'ok');
    assert.strictEqual(byId.A.rounds, 1);
    assert.strictEqual(byId.A.published_in_window, 2);
    assert.strictEqual(byId.A.next_index, 1);
    assert.strictEqual(byId.A.next_topic, 't2');
    assert.strictEqual(byId.A.untracked, 5, 'content_count 9 - 已发 4');
    assert.strictEqual(byId.B.untracked, 6, '无 content_count 时退回 estimatedTotal - 0');
    assert.ok(byId.A.anomalies.find((a) => a.rule === 'multi-per-day'));
    assert.ok(byId.A.anomalies.find((a) => a.rule === 'missing-article-file'));
    assert.ok(byId.A.anomalies.find((a) => a.rule === 'stale-kb-id'));
    assert.strictEqual(byId.B.health, 'never');
    assert.ok(byId.B.anomalies.find((a) => a.rule === 'never-published'));
    assert.strictEqual(byId.C.health, 'stale');
    assert.ok(byId.C.anomalies.find((a) => a.rule === 'orphan-state'));
    assert.strictEqual(s.totals.in_window, 2);
    assert.strictEqual(s.totals.health.never, 1);
    assert.ok(s.actions[0].includes('已失效'), '失效 ID 是 high，应排在建议首位');
    assert.ok(s.actions.some((a) => a.includes('--kb B')), '未发布应有可执行的 publish 命令');
    assert.ok(s.actions.some((a) => a.includes('--reset --kb C')));
    const md = ops.renderSummaryMarkdown(s);
    assert.ok(md.includes('| 甲知识号 | 正常 |'));
    assert.ok(md.includes('知识库共 9 个条目，12 位成员'));
    assert.ok(md.includes('## 建议动作'));
    const mdOffline = ops.renderSummaryMarkdown(s, { live: false });
    assert.ok(mdOffline.includes('--no-kb'));
  });
  await test('选题池轮转 ≥2 轮 → pool-recycled 建议', () => {
    const state = { schemaVersion: 2, byKb: { B: { last_index: 1, last_date: '2026-12-02', published: Array.from({ length: 4 }, (_, i) => ({ date: '2026-12-02', title: `u${i}`, category: 'S1', kb_name: '乙' })) } } };
    const s = ops.computeSummary({ state, topics: ops.parsePublisherTopics(topics), today: '2026-12-02' });
    const b = s.knowledge_bases.find((kb) => kb.kbId === 'B');
    assert.strictEqual(b.rounds, 2);
    assert.ok(b.anomalies.find((a) => a.rule === 'pool-recycled'));
  });

  console.log('\n== note-content: prepareNoteContent / bodies ==');
  await test('缺 H1 时前置 # title；已有 H1 以正文为准并标记 title_ignored', () => {
    const a = note.prepareNoteContent({ content: '正文第一行\n\n第二行', title: '我的标题' });
    assert.ok(a.content.startsWith('# 我的标题\n\n正文第一行'));
    assert.strictEqual(a.title, '我的标题');
    assert.strictEqual(a.h1_in_body, false);
    const b = note.prepareNoteContent({ content: '# 正文标题\n内容', title: '另一个' });
    assert.strictEqual(b.title, '正文标题');
    assert.strictEqual(b.title_ignored, true);
    assert.ok(b.content.startsWith('# 正文标题'));
  });
  await test('无 H1 且无 --title → 报错；空内容 → 报错', () => {
    assert.throws(() => note.prepareNoteContent({ content: '只有正文' }), /请二选一/);
    assert.throws(() => note.prepareNoteContent({ content: '   \n ' }), /内容为空/);
  });
  await test('文件来源严格 UTF-8：非法字节与 BOM', () => {
    const bad = path.join(os.tmpdir(), `nbder-ima-kb-ops-bad-${Date.now()}.md`);
    fs.writeFileSync(bad, Buffer.from([0x23, 0x20, 0xd6, 0xd0, 0xce, 0xc4])); // GBK 的 "# 中文"
    assert.throws(() => note.prepareNoteContent({ file: bad, title: 'x' }), /不是合法 UTF-8/);
    const bom = path.join(os.tmpdir(), `nbder-ima-kb-ops-bom-${Date.now()}.md`);
    fs.writeFileSync(bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# 带BOM\n正文', 'utf8')]));
    assert.strictEqual(note.prepareNoteContent({ file: bom }).title, '带BOM');
    fs.unlinkSync(bad);
    fs.unlinkSync(bom);
  });
  await test('请求体形状：import_doc 不含 title；add_knowledge media_type=11', () => {
    const body = note.buildImportDocBody({ content: '# T\n正文' }, { folderName: '笔记本A' });
    assert.deepStrictEqual(body, { content_format: 1, content: '# T\n正文', folder_name: '笔记本A' });
    assert.ok(!('title' in body));
    assert.deepStrictEqual(note.buildAddKnowledgeBody({ noteId: 'n1', title: 'T', knowledgeBaseId: 'k1', folderId: '' }), {
      media_type: 11, note_info: { content_id: 'n1' }, title: 'T', knowledge_base_id: 'k1',
    });
  });

  console.log('\n== audit: collectKnowledgeBase / fetchInfoTolerant / resolveTargets ==');
  const listRoutes = {
    'openapi/wiki/v1/get_knowledge_list': (body) => {
      if (!body.folder_id) return ok({ knowledge_list: [file('r1', 'a'), folder('folder_F1', '一'), folder('folder_F0', '空壳')], is_end: true, current_path: [{ folder_id: KB.id, name: KB.name }] });
      if (body.folder_id === 'folder_F1') return ok({ knowledge_list: [file('s1', 'c', 'folder_F1'), file('s2', 'd', 'folder_F1'), folder('folder_F2', '二')], is_end: true });
      if (body.folder_id === 'folder_F2') return ok({ knowledge_list: [file('t1', 'e', 'folder_F2')], is_end: true });
      if (body.folder_id === 'folder_F0') return ok({ knowledge_list: [], is_end: true });
      throw new Error('unexpected');
    },
  };
  await test('递归采集：maxDepth=1 只下探一层，记录每个文件夹实际子项数，rootFileCount 正确', async () => {
    const { imaApi, calls } = makeImaApi(listRoutes);
    const one = await collectKnowledgeBase({ imaApi }, KB.id, { recurse: true, maxDepth: 1 });
    assert.strictEqual(one.rootFileCount, 1, '根目录直接放置的文件数（parent_folder_id 等于 kb id，不能靠空值判断）');
    assert.strictEqual(one.files.length, 3, 'r1 + s1 + s2；F2 在第 2 层不下探');
    assert.deepStrictEqual(one.folders.map((f) => f.folder_id), ['folder_F1', 'folder_F0', 'folder_F2']);
    assert.deepStrictEqual(one.folderCounts.get('folder_F1'), { files: 2, folders: 1 });
    assert.ok(!one.folderCounts.has('folder_F2'), '超过 maxDepth 未下探的文件夹不进计数');
    assert.strictEqual(one.pages, 3);
    assert.ok(!calls.some((c) => c.body.folder_id === 'folder_F2'));
    const two = await collectKnowledgeBase({ imaApi }, KB.id, { recurse: true, maxDepth: 2 });
    assert.strictEqual(two.files.length, 4, '再下探 F2 得到 t1');
    assert.ok(two.folderCounts.has('folder_F2'));
    const flat = await collectKnowledgeBase({ imaApi }, KB.id, { recurse: false });
    assert.strictEqual(flat.files.length, 1);
    assert.strictEqual(flat.folderCounts.size, 0);
  });
  await test('fetchInfoTolerant：220004 时按名称重解析；无名称时给出可操作错误', async () => {
    const staleId = 'YIP4vFMAX91jXHZgE1OGwmLu3sDxtZWLgDo5sy14RI0=';
    const { imaApi } = makeImaApi({
      'openapi/wiki/v1/get_knowledge_base': ({ ids }) => (ids[0] === staleId ? stale() : ok({ infos: { [ids[0]]: { id: ids[0], name: KB.name, description: 'd', recommended_questions: [] } } })),
      'openapi/wiki/v1/search_knowledge_base': () => ok({ info_list: [kbRow(KB.id, KB.name)], is_end: true }),
    });
    const r = await fetchInfoTolerant({ imaApi }, staleId, KB.name);
    assert.strictEqual(r.id, KB.id);
    assert.deepStrictEqual(r.refreshed, { from: staleId, to: KB.id });
    const good = await fetchInfoTolerant({ imaApi }, KB.id, KB.name);
    assert.strictEqual(good.info.name, KB.name);
    assert.strictEqual(good.refreshed, null);
    await assert.rejects(() => fetchInfoTolerant({ imaApi }, staleId, ''), (err) => err.code === 220004 && /search_knowledge_base/.test(err.message));
  });
  await test('resolveTargets：互斥范围、--kb 直传、默认走 publisher（可用 IMA_PUBLISHER_DIR 重定向）', () => {
    const log = () => {};
    assert.throws(() => resolveTargets({ publisher: true, kb: [], kbName: [], all: true }, log), /只能选一种/);
    assert.deepStrictEqual(resolveTargets({ publisher: false, kb: ['x', 'y'], kbName: [], all: false }, log).ids, ['x', 'y']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-pub-'));
    fs.mkdirSync(path.join(dir, 'publisher'));
    fs.writeFileSync(path.join(dir, 'publisher', 'topics.json'), JSON.stringify(topics));
    const prev = process.env.IMA_PUBLISHER_DIR;
    process.env.IMA_PUBLISHER_DIR = dir;
    try {
      const t = resolveTargets({ publisher: false, kb: [], kbName: [], all: false }, log);
      assert.strictEqual(t.fromPublisher, true);
      assert.deepStrictEqual(t.ids, ['A', 'B']);
      assert.strictEqual(t.namesById.get('A'), '甲知识号');
    } finally {
      if (prev === undefined) delete process.env.IMA_PUBLISHER_DIR;
      else process.env.IMA_PUBLISHER_DIR = prev;
    }
  });

  console.log('\n== summary: fetchLive / estimateTotal / 离线冒烟 ==');
  await test('fetchLive：正常取 content_count；220004 时按名称重解析并返回 stale-kb-id 问题', async () => {
    const staleId = 'YIP4vFM=';
    const { imaApi } = makeImaApi({
      'openapi/wiki/v1/get_knowledge_base': ({ ids }) => (ids[0] === staleId ? stale() : ok({ infos: { [ids[0]]: { id: ids[0] } } })),
      'openapi/wiki/v1/search_knowledge_base': ({ query }) => ok({ info_list: [kbRow(KB.id, KB.name), kbRow('ima_kb_other', KB.name + '（备份）')], is_end: true }),
    });
    const okR = await fetchLive({ imaApi }, KB.id, KB.name);
    assert.deepStrictEqual(okR.live, { content_count: 50, member_count: 102, source: 'search' });
    assert.strictEqual(okR.issue, null);
    const bad = await fetchLive({ imaApi }, staleId, KB.name);
    assert.strictEqual(bad.id, KB.id);
    assert.strictEqual(bad.issue.rule, 'stale-kb-id');
    assert.ok(/请更新 topics\.json/.test(bad.issue.message));
    await assert.rejects(() => fetchLive({ imaApi }, staleId, ''), (err) => err.code === 220004);
  });
  await test('estimateTotal 兜底 = 根目录文件 + Σ folder.file_number', () => {
    assert.deepStrictEqual(
      estimateTotal({ files: [{}, {}, {}], folders: [{ file_number: 2 }, { file_number: '5' }], pages: 1 }),
      { rootFiles: 3, folders: 2, estimatedTotal: 10, pages: 1 },
    );
  });
  await test('summary.cjs --no-kb --json 对真实 publisher 文件离线运行', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'summary.cjs'), '--no-kb', '--json'], { encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.ok(report.knowledge_bases.length >= 1);
    assert.ok(Array.isArray(report.actions));
    assert.strictEqual(report.window.days, 7);
  });
  await test('audit.cjs --help / note-to-kb.cjs --help 退出 0', () => {
    for (const f of ['audit.cjs', 'note-to-kb.cjs', 'summary.cjs']) {
      const r = spawnSync(process.execPath, [path.join(__dirname, f), '--help'], { encoding: 'utf8', timeout: 10000 });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(r.stdout.includes('用法'));
    }
  });
  await test('note-to-kb.cjs 参数校验失败时退出 1 且 stderr 为 JSON', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'note-to-kb.cjs'), '--file', 'x.md'], { encoding: 'utf8', timeout: 10000 });
    assert.strictEqual(r.status, 1);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, -100);
    assert.ok(/--kb/.test(err.msg));
  });
  await test('note-to-kb.cjs --dry-run：旧格式 kbId 在任何写入前被拦截（220004）', () => {
    const draft = tmpFile('draft.md', '# 测试标题\n正文');
    const r = spawnSync(process.execPath, [path.join(__dirname, 'note-to-kb.cjs'), '--file', draft, '--kb', 'YIP4vFMA=', '--dry-run'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, IMA_API_SCRIPT: path.join(__dirname, '..', '..', 'nbder-ima-skill', 'ima_api.cjs') } });
    assert.strictEqual(r.status, 1, r.stderr);
    const err = JSON.parse(r.stderr);
    assert.strictEqual(err.code, 220004);
    assert.ok(/ima_kb_XXXXXXXX/.test(err.msg));
    assert.strictEqual(r.stdout, '', 'dry-run 失败不应有 stdout 输出');
  });

  console.log(`\n${passCount}/${testCount} 通过`);
  if (failures.length) {
    console.log('失败用例：');
    for (const f of failures) console.log(`  - ${f.name}: ${f.err.message}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
