#!/usr/bin/env node
/**
 * nbder-ima-kb-ops 离线测试：规则引擎、分页/重试、参数解析、运营摘要、笔记内容准备、递归采集、失效 ID 自愈、
 * 网页补源（import_urls 分批 / 结果归一 / 写入后验证 / dry-run / 复查）。
 * 一键运行：node scripts/test-kb-ops.cjs
 *
 * 前置条件：无需真实凭证、无网络。IMA API 用 stub 的 imaApi 替代，响应形状按 2026-12 实测：
 *   - 知识库条目 { kb_id, kb_name, content_count, member_count, ... }
 *   - 列表条目 { media_id, media_type, parent_folder_id, tags, title }，media_type=99 是文件夹
 *   - 根目录条目的 parent_folder_id 等于知识库 ID；旧格式 ID 返回 code=220004
 *   - get_media_info 的网页条目返回 ima.qq.com/wiki 分享页；search_knowledge 能按特征句找回 media_id
 * 唯一接触真实文件的是 summary.cjs 的离线冒烟（只读同级 nbder-ima-publisher 的 topics/state）。
 * 最后两例会真实调用 API（只读）：用旧格式 kbId 走 --dry-run，预期被 220004 拦下。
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
const urlImport = require('../lib/url-import.cjs');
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

  console.log('\n== url-import: parseEntry / parseUrlEntries / chunk / parseImportResults ==');
  await test('条目：`URL | 特征句`、注释与空行、同 URL 去重并保留特征句', () => {
    assert.deepStrictEqual(urlImport.parseEntry('https://a.com/x'), { url: 'https://a.com/x', expect: '' });
    assert.deepStrictEqual(urlImport.parseEntry('  https://a.com/x | 正文里的一句原话  ', '第 3 行'), { url: 'https://a.com/x', expect: '正文里的一句原话' });
    const list = tmpFile('urls.txt', '# 注释\n\nhttps://a.com/1\nhttps://a.com/2 | 特征乙\nhttps://a.com/1 | 特征甲\n');
    const entries = urlImport.parseUrlEntries({ urls: ['https://a.com/2', 'https://b.com/3 | 丙'], file: list });
    // 同一 URL 出现多次只留一条：先出现的没有特征句时，由后面带特征句的那条补上
    assert.deepStrictEqual(entries, [
      { url: 'https://a.com/2', expect: '特征乙' }, { url: 'https://b.com/3', expect: '丙' }, { url: 'https://a.com/1', expect: '特征甲' },
    ]);
    assert.deepStrictEqual(urlImport.chunk(Array.from({ length: 23 }, (_, i) => i), urlImport.MAX_URLS_PER_CALL).map((c) => c.length), [10, 10, 3]);
  });
  await test('条目：非法链接报出位置；清单文件不是 UTF-8 时拒绝（特征句乱码会让验证静默失败）', () => {
    assert.throws(() => urlImport.parseEntry('ftp://a.com/x', 'urls.txt 第 2 行'), (err) => err.code === -100 && /urls\.txt 第 2 行/.test(err.message) && /http\(s\)/.test(err.message));
    assert.throws(() => urlImport.parseEntry(' | 只有特征句', '第 1 行'), /不是合法/);
    assert.throws(() => urlImport.parseUrlEntries({ urls: [] }), /没有可导入的链接/);
    const gbk = path.join(os.tmpdir(), `nbder-ima-kb-ops-urls-${Date.now()}.txt`);
    fs.writeFileSync(gbk, Buffer.concat([Buffer.from('https://a.com/1 | '), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])])); // GBK 的「中文」
    assert.throws(() => urlImport.parseUrlEntries({ file: gbk }), /不是合法 UTF-8/);
    fs.unlinkSync(gbk);
  });
  await test('parseImportResults：兼容 map 与数组形状；ret_code≠0 或缺结果都不算导入成功', () => {
    const urls = ['https://a/1', 'https://a/2', 'https://a/3'];
    const byMap = urlImport.parseImportResults({ results: { 'https://a/1': { url: 'https://a/1', ret_code: 0, media_id: 'm1' }, 'https://a/2': { url: 'https://a/2', ret_code: 1 }, 'https://a/3': { url: 'https://a/3', ret_code: 0, media_id: 'm3' } } }, urls);
    assert.deepStrictEqual(byMap.map((r) => [r.status, r.media_id, r.ret_code]), [['pending', 'm1', 0], ['rejected', '', 1], ['pending', 'm3', 0]]);
    const byArray = urlImport.parseImportResults({ results: [{ url: 'https://a/1', code: 0, media_id: 'm1' }] }, urls);
    assert.deepStrictEqual(byArray.map((r) => r.status), ['pending', 'error', 'error']);
    const keyedOnly = urlImport.parseImportResults({ results: { 'https://a/1': { ret_code: 0, media_id: 'm1' } } }, ['https://a/1']);
    assert.strictEqual(keyedOnly[0].media_id, 'm1');
    const noMedia = urlImport.parseImportResults({ results: { 'https://a/1': { ret_code: 0 } } }, ['https://a/1']);
    assert.strictEqual(noMedia[0].status, 'rejected');
  });
  await test('classifyAccessUrl：COS 快照 / 原链接 / IMA 分享页 / 仅客户端 / 无链接', () => {
    assert.strictEqual(urlImport.classifyAccessUrl({ url: 'https://skb.ima.myqcloud.com/x?sign=1' }).kind, 'snapshot');
    assert.strictEqual(urlImport.classifyAccessUrl({ url: 'https://mp.weixin.qq.com/s/abc' }).kind, 'original');
    assert.strictEqual(urlImport.classifyAccessUrl({ url: 'https://ima.qq.com/wiki/?shareId=abc' }).kind, 'viewer-page');
    assert.strictEqual(urlImport.classifyAccessUrl({ url: 'chrome://note/?docid=abc' }).kind, 'client-only');
    assert.deepStrictEqual(urlImport.classifyAccessUrl(null), { kind: 'none' });
    assert.strictEqual(urlImport.classifyAccessUrl({ url: 'not a url' }).kind, 'unknown');
  });

  console.log('\n== url-import: runImport / verifyImport ==');
  const U = (n) => `https://src.example/${n}`;
  const REJECTED_URL = U('reject');
  const SEARCH_SUFFIX = { 特征甲: 'a', 特征乙: 'b' }; // 特征句 → 对应条目的 media_id 后缀
  /** 补源流程的 stub：listed = 列表接口返回哪些 media_id（默认返回已受理的）；hitAfter = 某特征句第几次检索才命中。 */
  function makeEnrichApi({ listed = null, hitAfter = {}, searchError = false } = {}) {
    const accepted = [];
    const counts = { list: 0, search: {} };
    const mediaOf = (url) => `m_${url.slice(U('').length)}`;
    const { imaApi, calls } = makeImaApi({
      'openapi/wiki/v1/import_urls': (body) => {
        accepted.push(...body.urls.filter((u) => u !== REJECTED_URL).map(mediaOf));
        return ok({ results: Object.fromEntries(body.urls.map((u) => [u, u === REJECTED_URL ? { url: u, ret_code: 1 } : { url: u, ret_code: 0, media_id: mediaOf(u) }])) });
      },
      'openapi/wiki/v1/get_knowledge_list': () => {
        counts.list += 1;
        return ok({ knowledge_list: (listed || accepted).map((id) => file(id, '网页标题', 'folder_src')), is_end: true, current_path: [] });
      },
      'openapi/wiki/v1/get_media_info': () => ok({ media_type: 2, url_info: { url: 'https://ima.qq.com/wiki/?shareId=x', headers: {} } }),
      'openapi/wiki/v1/search_knowledge': ({ query }) => {
        if (searchError) return { code: 110001, msg: '参数非法', data: {} };
        const n = (counts.search[query] = (counts.search[query] || 0) + 1);
        return ok({ info_list: [{ media_id: 'm_other', title: '别的条目' }, ...(n > (hitAfter[query] || 0) ? [{ media_id: mediaOf(U(SEARCH_SUFFIX[query] || 'x')), title: '网页标题', highlight_content: '' }] : [])] });
      },
    });
    return { imaApi, calls, counts };
  }
  const enrichPlan = (entries) => ({
    knowledge_base: { id: KB.id, name: KB.name, role_type: '创建者' },
    folder: { id: 'folder_src', name: '资料' },
    entries,
  });
  await test('runImport：23 条分 3 批（10/10/3），请求体同时带两个 ID、urls 为扁平数组；被拒的条目标记 rejected', async () => {
    const entries = Array.from({ length: 23 }, (_, i) => ({ url: i === 5 ? REJECTED_URL : U(String(i)), expect: '' }));
    const { imaApi, calls } = makeEnrichApi();
    const { results, importError } = await urlImport.runImport({ imaApi }, enrichPlan(entries), { log: () => {} });
    assert.strictEqual(importError, '');
    const writes = calls.filter((c) => c.apiPath === urlImport.IMPORT_URLS_API);
    assert.deepStrictEqual(writes.map((c) => c.body.urls.length), [10, 10, 3]);
    for (const c of writes) {
      assert.strictEqual(c.body.knowledge_base_id, KB.id);
      assert.strictEqual(c.body.folder_id, 'folder_src');
      assert.ok(Array.isArray(c.body.urls) && c.body.urls.every((u) => typeof u === 'string'));
    }
    assert.strictEqual(results.filter((r) => r.status === 'pending').length, 22);
    assert.strictEqual(results[5].status, 'rejected');
  });
  await test('runImport：某一批整体失败即停止，后面的条目保持 not-imported 并带 importError', async () => {
    let n = 0;
    const { imaApi, calls } = makeImaApi({ 'openapi/wiki/v1/import_urls': (body) => (++n === 2 ? { code: 220001, msg: '知识库名称不匹配', data: {} } : ok({ results: Object.fromEntries(body.urls.map((u) => [u, { url: u, ret_code: 0, media_id: 'm_' + u }])) })) });
    const entries = Array.from({ length: 25 }, (_, i) => ({ url: U(i), expect: '' }));
    const logs = [];
    const { results, importError } = await urlImport.runImport({ imaApi }, enrichPlan(entries), { log: (m, l) => logs.push([m, l]) });
    assert.strictEqual(calls.length, 2);
    assert.match(importError, /名称不匹配/);
    assert.deepStrictEqual(results.map((r) => r.status).reduce((acc, s) => ({ ...acc, [s]: (acc[s] || 0) + 1 }), {}), { pending: 10, 'not-imported': 15 });
    assert.ok(logs.some(([m, l]) => l === 'error' && /第 2\/3 批/.test(m)));
  });
  await test('verifyImport（wait=0）：检索命中 → indexed；无特征句 → present；不在列表里 → missing', async () => {
    const entries = [{ url: U('a'), expect: '特征甲' }, { url: U('b'), expect: '' }, { url: U('c'), expect: '特征丙' }];
    const api = makeImaApi({
      'openapi/wiki/v1/get_knowledge_list': () => ok({ knowledge_list: [file('m_a', '网页标题', 'folder_src'), file('m_b', '网页标题', 'folder_src')], is_end: true }),
      'openapi/wiki/v1/get_media_info': () => ok({ media_type: 2, url_info: { url: 'https://ima.qq.com/wiki/?shareId=x', headers: {} } }),
      'openapi/wiki/v1/search_knowledge': ({ query }) => ok({ info_list: query === '特征甲' ? [{ media_id: 'm_other' }, { media_id: 'm_a' }] : [] }),
    });
    const results = entries.map((e) => ({ url: e.url, expect: e.expect, media_id: `m_${e.url.slice(-1)}`, status: 'pending', ret_code: 0 }));
    await urlImport.verifyImport({ imaApi: api.imaApi }, { kbId: KB.id, folderId: 'folder_src', results });
    assert.deepStrictEqual(results.map((r) => r.status), ['indexed', 'present', 'missing']);
    assert.strictEqual(results[0].search_rank, 2, '命中名次从 1 开始');
    assert.strictEqual(results[0].access.kind, 'viewer-page');
    assert.deepStrictEqual(api.calls.find((c) => c.apiPath === 'openapi/wiki/v1/search_knowledge').body, { query: '特征甲', knowledge_base_id: KB.id });
    assert.strictEqual(urlImport.landingOf(results), 'failed');
  });
  await test('verifyImport（--wait）：按间隔重试检索直到命中；等待期间不把条目判成消失，最后一轮才复查列表', async () => {
    let clock = 0;
    const sleeps = [];
    const { imaApi, counts } = makeEnrichApi({ hitAfter: { 特征甲: 2 } });
    const results = [{ url: U('a'), expect: '特征甲', media_id: 'm_a', status: 'pending', ret_code: 0 }];
    await urlImport.verifyImport({ imaApi }, {
      kbId: KB.id, folderId: 'folder_src', results, wait: 30, interval: 5,
      now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    });
    assert.strictEqual(results[0].status, 'indexed');
    assert.strictEqual(results[0].search_rounds, 3);
    assert.deepStrictEqual(sleeps, [5000, 5000]);
    assert.strictEqual(counts.list, 0, '全部提前命中时不必再复查列表');
    const second = makeEnrichApi({ listed: ['m_a'], hitAfter: { 特征甲: 99 } });
    const results2 = [{ url: U('a'), expect: '特征甲', media_id: 'm_a', status: 'pending', ret_code: 0 }];
    clock = 0;
    await urlImport.verifyImport({ imaApi: second.imaApi }, { kbId: KB.id, folderId: 'folder_src', results: results2, wait: 20, interval: 5, now: () => clock, sleep: async (ms) => { clock += ms; } });
    assert.strictEqual(results2[0].status, 'present', '超时仍未命中 → 已入库未确认索引');
    assert.strictEqual(second.counts.list, 1, '最后一轮复查一次列表');
    assert.strictEqual(second.counts.search['特征甲'], 5, '0/5/10/15/20 秒各检索一次');
    assert.strictEqual(urlImport.landingOf(results2), 'unverified');
  });
  await test('verifyImport：等到最后一轮列表里已没有该条目 → missing；检索报错不中断并记录 search_error', async () => {
    let clock = 0;
    const { imaApi, counts } = makeEnrichApi({ listed: [], hitAfter: { 特征甲: 99 } });
    const results = [{ url: U('a'), expect: '特征甲', media_id: 'm_a', status: 'pending', ret_code: 0 }];
    await urlImport.verifyImport({ imaApi }, { kbId: KB.id, folderId: 'folder_src', results, wait: 10, interval: 5, now: () => clock, sleep: async (ms) => { clock += ms; } });
    assert.strictEqual(results[0].status, 'missing');
    assert.strictEqual(counts.list, 1);
    assert.strictEqual(counts.search['特征甲'], 2, '0 秒、5 秒各检索一次；10 秒的最后一轮先查列表，发现已消失就不再检索');
    const second = makeEnrichApi({ listed: ['m_a'], searchError: true });
    const results2 = [{ url: U('a'), expect: '特征甲', media_id: 'm_a', status: 'pending', ret_code: 0 }];
    await urlImport.verifyImport({ imaApi: second.imaApi }, { kbId: KB.id, folderId: 'folder_src', results: results2 });
    assert.strictEqual(results2[0].status, 'present');
    assert.match(results2[0].search_error, /参数非法/);
  });
  await test('报告：汇总、落地状态、下一步提示；Markdown 不展示 media_id', () => {
    const plan = enrichPlan([]);
    const results = [
      { url: U('a'), expect: '特征甲', media_id: 'm_a', status: 'indexed', ret_code: 0, search_rank: 1, access: { kind: 'viewer-page' } },
      { url: U('b'), expect: '特征乙', media_id: 'm_b', status: 'present', ret_code: 0, search_rounds: 3 },
      { url: REJECTED_URL, expect: '', media_id: '', status: 'rejected', ret_code: 1 },
    ];
    const report = urlImport.buildReport({ plan, results, importError: '', wait: 600, interval: 15 });
    assert.deepStrictEqual(report.summary, { total: 3, indexed: 1, present: 1, missing: 0, rejected: 1, 'not-imported': 0 });
    assert.strictEqual(report.landing, 'failed');
    assert.match(report.next, /换一个来源/);
    assert.match(report.next, /--reverify/);
    const md = urlImport.renderImportMarkdown(report);
    assert.ok(md.includes('| ' + U('a') + ' | 已索引 |') && md.includes('导入被拒') && md.includes('按特征句检索 3 次未命中'));
    assert.ok(!md.includes('m_a') && !md.includes(KB.id), '给人看的报告不展示内部 ID');
    assert.strictEqual(urlImport.landingOf(results.slice(0, 1)), 'verified');
    assert.strictEqual(urlImport.landingOf(results.slice(0, 2)), 'unverified');
  });

  console.log('\n== import-urls.cjs（CLI，IMA_API_SCRIPT 指向桩）==');
  const STUB_A = 'https://src.example/a';
  const STUB_B = 'https://src.example/b';
  const STUB_SRC = `
    const fs = require('fs');
    const log = (apiPath, body) => { if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ apiPath, body }) + '\\n'); };
    const ok = (data) => JSON.stringify({ code: 0, msg: 'success', data });
    const written = [];
    const A = ${JSON.stringify(STUB_A)};
    const B = ${JSON.stringify(STUB_B)};
    const REJECTED = ${JSON.stringify(REJECTED_URL)};
    module.exports = { imaApi: async (apiPath, body) => {
      log(apiPath, body);
      if (apiPath === 'openapi/wiki/v1/search_knowledge_base') {
        return ok({ info_list: [{ kb_id: 'ima_kb_stub', kb_name: '测试库', role_type: process.env.STUB_ROLE || '创建者' }], is_end: true });
      }
      if (apiPath === 'openapi/wiki/v1/get_knowledge_base') return ok({ infos: { ima_kb_stub: { id: 'ima_kb_stub', name: '测试库' } } });
      if (apiPath === 'openapi/wiki/v1/get_knowledge_list') {
        if (!body.folder_id) return ok({ knowledge_list: [{ media_id: 'folder_src', title: '资料', media_type: 99, parent_folder_id: 'ima_kb_stub', tags: [] }], is_end: true, current_path: [] });
        // 「资料」文件夹里始终有 a / b 两条网页条目（--reverify 在新进程里跑，不能依赖进程内状态）
        const urls = process.env.STUB_EMPTY_FOLDER ? [] : [A, B];
        return ok({ knowledge_list: urls.map((u) => ({ media_id: 'm_' + u.slice(-1), title: '网页标题', media_type: 2, parent_folder_id: 'folder_src', tags: [] })), is_end: true, current_path: [] });
      }
      if (apiPath === 'openapi/wiki/v1/import_urls') { written.push(body.urls); return ok({ results: Object.fromEntries(body.urls.map((u) => [u, u === REJECTED ? { url: u, ret_code: 1 } : { url: u, ret_code: 0, media_id: 'm_' + u.slice(-1) }])) }); }
      if (apiPath === 'openapi/wiki/v1/get_media_info') return ok({ media_type: 2, url_info: { url: 'https://ima.qq.com/wiki/?shareId=x', headers: {} } });
      if (apiPath === 'openapi/wiki/v1/search_knowledge') {
        // 特征甲 → 条目 a；STUB_SEARCH_HIT_ALL=1 时任何特征句都命中条目 b
        const id = body.query === '特征甲' ? 'a' : (process.env.STUB_SEARCH_HIT_ALL === '1' ? 'b' : '');
        return ok({ info_list: id ? [{ media_id: 'm_' + id, title: '网页标题', highlight_content: '', media_type: 2 }] : [] });
      }
      throw new Error('stub 未实现 ' + apiPath);
    } };
  `;
  let stubRun = 0;
  function runImportCli(dir, args, env = {}) {
    stubRun += 1;
    const stubLog = path.join(dir, `stub-calls-${stubRun}.log`);
    const r = spawnSync(process.execPath, [path.join(__dirname, 'import-urls.cjs'), ...args], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, IMA_API_SCRIPT: path.join(dir, 'ima_api.cjs'), STUB_LOG: stubLog, ...env },
    });
    const calls = fs.existsSync(stubLog) ? fs.readFileSync(stubLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { ...r, calls, stdout: r.stdout ? JSON.parse(r.stdout) : null };
  }
  await test('dry-run：解析知识库与文件夹、输出分批计划，全程不调用 import_urls', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-import-'));
    fs.writeFileSync(path.join(dir, 'ima_api.cjs'), STUB_SRC);
    fs.writeFileSync(path.join(dir, 'urls.txt'), `# 清单\n${STUB_A} | 特征甲\n${STUB_B} | 特征乙\n${REJECTED_URL}\n`);
    const r = runImportCli(dir, ['--kb-name', '测试库', '--folder', '资料', '--file', path.join(dir, 'urls.txt'), '--dry-run']);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout.data.dry_run, true);
    assert.strictEqual(r.stdout.data.knowledge_base.role_type, '创建者');
    assert.deepStrictEqual([r.stdout.data.folder.id, r.stdout.data.folder.name], ['folder_src', '资料']);
    assert.strictEqual(r.stdout.data.batches, 1);
    assert.deepStrictEqual(r.stdout.data.verification, { with_expect: 2, wait_seconds: 0, interval_seconds: 15 });
    assert.ok(!r.calls.some((c) => c.apiPath === 'openapi/wiki/v1/import_urls'));
  });
  await test('角色是「普通成员」时在任何写入前拒绝；文件夹名不存在时列出候选', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-import-'));
    fs.writeFileSync(path.join(dir, 'ima_api.cjs'), STUB_SRC);
    const member = runImportCli(dir, ['--kb-name', '测试库', '--url', STUB_A], { STUB_ROLE: '普通成员' });
    assert.strictEqual(member.status, 1);
    assert.match(JSON.parse(member.stderr).msg, /没有写入权限/);
    assert.ok(!member.calls.some((c) => c.apiPath === 'openapi/wiki/v1/import_urls'));
    const noFolder = runImportCli(dir, ['--kb-name', '测试库', '--folder', '不存在', '--url', STUB_A, '--dry-run']);
    assert.strictEqual(noFolder.status, 1);
    assert.match(JSON.parse(noFolder.stderr).msg, /现有：资料/);
    const root = runImportCli(dir, ['--kb', 'ima_kb_stub', '--url', STUB_A, '--dry-run']);
    assert.strictEqual(root.status, 0, root.stderr);
    assert.deepStrictEqual([root.stdout.data.folder.id, root.stdout.data.folder.name], ['ima_kb_stub', '根目录'], '省略 --folder = 根目录，folder_id 传知识库 ID');
  });
  await test('写入（桩）：已索引 / 未确认 / 被拒并存 → 退出 2；--save 落盘 JSON+MD', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-import-'));
    fs.writeFileSync(path.join(dir, 'ima_api.cjs'), STUB_SRC);
    fs.writeFileSync(path.join(dir, 'urls.txt'), `${STUB_A} | 特征甲\n${STUB_B} | 特征乙\n${REJECTED_URL}\n`);
    const r = runImportCli(dir, ['--kb-name', '测试库', '--folder', '资料', '--file', path.join(dir, 'urls.txt'), '--save', path.join(dir, 'enrich')]);
    assert.strictEqual(r.status, 2, r.stderr);
    assert.deepStrictEqual(r.stdout.data.summary, { total: 3, indexed: 1, present: 1, missing: 0, rejected: 1, 'not-imported': 0 });
    assert.strictEqual(r.stdout.data.landing, 'failed');
    const write = r.calls.find((c) => c.apiPath === 'openapi/wiki/v1/import_urls');
    assert.deepStrictEqual(write.body, { knowledge_base_id: 'ima_kb_stub', folder_id: 'folder_src', urls: [STUB_A, STUB_B, REJECTED_URL] });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'enrich.json'), 'utf8'));
    assert.strictEqual(saved.summary.indexed, 1);
    const md = fs.readFileSync(path.join(dir, 'enrich.md'), 'utf8');
    assert.ok(md.includes('网页补源报告') && md.includes('| 已索引 |') && md.includes('| 导入被拒 |'));
    assert.ok(!md.includes('m_a'));
  });
  await test('--reverify：只读复查未确认的条目，命中后退出 0；没有待复查条目时直接返回', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbder-ima-kb-ops-import-'));
    fs.writeFileSync(path.join(dir, 'ima_api.cjs'), STUB_SRC);
    fs.writeFileSync(path.join(dir, 'urls.txt'), `${STUB_A} | 特征甲\n${STUB_B} | 特征乙\n`);
    const first = runImportCli(dir, ['--kb-name', '测试库', '--folder', '资料', '--file', path.join(dir, 'urls.txt'), '--save', path.join(dir, 'enrich')]);
    assert.strictEqual(first.status, 2);
    const again = runImportCli(dir, ['--reverify', path.join(dir, 'enrich.json'), '--save', path.join(dir, 'enrich')], { STUB_SEARCH_HIT_ALL: '1' });
    assert.strictEqual(again.status, 0, again.stderr);
    assert.strictEqual(again.stdout.data.summary.indexed, 2);
    assert.strictEqual(again.stdout.data.landing, 'verified');
    assert.ok(!again.calls.some((c) => c.apiPath === 'openapi/wiki/v1/import_urls'), '复查不写入');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'enrich.json'), 'utf8')).summary.indexed, 2, '带 --save 时复查结果写回报告');
    const none = runImportCli(dir, ['--reverify', path.join(dir, 'enrich.json')]);
    assert.strictEqual(none.status, 0, none.stderr);
    assert.match(none.stdout.msg, /没有需要复查/);
    assert.strictEqual(none.calls.length, 0);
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
  await test('audit.cjs / summary.cjs / note-to-kb.cjs / import-urls.cjs --help 退出 0', () => {
    for (const f of ['audit.cjs', 'note-to-kb.cjs', 'summary.cjs', 'import-urls.cjs']) {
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
  await test('import-urls.cjs --dry-run：旧格式 kbId 在任何写入前被拦截（220004）', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'import-urls.cjs'), '--kb', 'YIP4vFMA=', '--url', 'https://example.com/a', '--dry-run'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, IMA_API_SCRIPT: path.join(__dirname, '..', '..', 'nbder-ima-skill', 'ima_api.cjs') } });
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
