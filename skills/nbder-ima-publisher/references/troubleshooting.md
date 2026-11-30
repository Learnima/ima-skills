# 踩坑记录 & 排障指南

## 1. 认证方式：用户凭证 vs 平台环境变量

### 问题

用户提供的 Client ID / API Key 凭证返回 401 Unauthorized。

### 原因

用户凭证（从 https://ima.qq.com/agent-interface 获取）可能已过期或格式不对。

### 解决

使用平台环境变量 `$IMA_OPENAPI_CLIENTID` / `$IMA_OPENAPI_APIKEY`（推荐）。`publish.cjs` 的 `callImaApi` 通过子进程环境变量把凭证传给 `ima_api.cjs`，不在调用处硬传 credentials：

**关键代码**：
```javascript
const env = {
  ...process.env,
  IMA_OPENAPI_CLIENTID: openapiConfig.clientId,
  IMA_OPENAPI_APIKEY: openapiConfig.apiKey,
};
execFileSync('node', [scriptPath, apiPath, JSON.stringify(body)], { env, timeout: 30000 });
```

**不要做的事**：不要在 setup.sh 中 `export IMA_OPENAPI_CLIENTID=xxx`，因为会覆盖平台环境变量。

---

## 2. 分页查询遗漏知识号

### 问题

用户说有 4 个知识号，但 API 只返回了 3 个。

### 原因

`get_knowledge_base_list` 是 cursor 分页，单次只返回一页。只取第一页会漏掉后续页里的知识号。

### 解决

用会自动翻完所有页的封装，别自己只查一页：

```javascript
const list = await client.getAllKnowledgeBases({ type: 1003 });
```

手动翻页时，把上一页的 `next_cursor` 透传进下一次请求，直到 `is_end === true`：

```javascript
{ params: [{ type: 1003, cursor: nextCursor, limit: 50 }] }
```

响应没有 `total` 字段，只能靠 `is_end` 判断结束。另外知识号可能分布在 type=1003 和 type=3 两类中，盘点时两个都要查（`scripts/count-kb.cjs` 已默认合并）。

---

## 3. 知识号 ≠ 知识库 ≠ 笔记

### 问题

用户说"写到知识号里"，但 agent 最初写到了笔记或普通知识库中。

### 原因

IMA 有多种内容容器，概念容易混淆。

### 解决

- **知识号 = 公开订阅知识库（type=1003，部分为 type=3）**
- 发布流程：创建笔记 → 添加到订阅知识库
- 不要写到 type=1001（我的知识库）或仅创建笔记不添加到知识库

### ⚠️ 特别注意：同名个人知识库混淆

查询知识库列表时，可能同时返回个人知识库和订阅知识库。例如本实例中存在一个名为「何云·openclaw 架构师」的个人知识库（kb_id=`PTKTABZWpoMJIYnOT3RK7o_39KTHx6EruKuL0hjK3ic=`），它**不是知识号**，名称与「OpenClaw 架构师」相似但完全不同。

**区分方法**：
- 查询时指定 `type: 1003` 只返回订阅知识库
- 检查 `statistics.member_count`：知识号有订阅成员，个人知识库通常只有 1 个成员
- 检查 `statistics.doc_count`：刚创建的知识号通常 0 内容，但有公开订阅属性

---

## 4. update_knowledge_base_basic_info 校验失败

### 问题

调用 update API 返回错误，提示名称不匹配。

### 原因

`current_name` 参数必须与知识库当前名称**完全一致**（包括空格、标点）。这是校验字段，防止误操作。

### 解决

```python
# 先查询获取当前名称
current_name = kb_info["name"]

# 更新时传入准确的 current_name
params = {
    "id": kb_id,
    "current_name": current_name,  # 必须完全匹配
    "update_fields": [1, 3, 4],
    "name": new_name,
    ...
}
```

---

## 5. Python 调用 Node.js 子进程的参数传递

### 问题

直接在 subprocess 命令中传递 JSON 参数，中文字符可能被转义或截断。

### 解决

使用临时文件传递参数：

```python
import tempfile, json

# 写参数到临时文件
with tempfile.NamedTemporaryFile(mode='w', suffix='.json', delete=False, encoding='utf-8') as f:
    json.dump(params, f, ensure_ascii=False)
    tmp_path = f.name

# Node.js 读取临时文件
script = f"""
const body = JSON.parse(fs.readFileSync('{tmp_path}', 'utf-8'));
imaApi('{path}', body, {{ forceCheck: false }}).then(...)
"""

# 执行后删除临时文件
result = subprocess.run(["node", "-e", script], ...)
os.unlink(tmp_path)
```

---

## 5.5. note_id 提取：API 返回格式不固定

### 问题

`import_doc` API 返回的 JSON 结构可能多种格式，note_id 在不同层级。

### 已知的返回格式

```json
// 格式 1：顶层
{ "note_id": "123456" }

// 格式 2：嵌套在 data 中
{ "data": { "note_id": "123456" } }

// 格式 3：用 id 而非 note_id
{ "id": "123456" }

// 格式 4：嵌套 + 不同字段名
{ "data": { "noteId": "123456" } }
```

### 解决

`publish.cjs` 的 `publishViaOpenapi` 中按优先级多路径提取：

```javascript
const noteId = noteResp.data?.note_id || noteResp.note_id || noteResp.data?.id;
if (!noteId) {
  throw new Error(`创建笔记后未获得 note_id: ${JSON.stringify(noteResp).substring(0, 200)}`);
}
```

提取不到时抛错并附带截断的原始返回内容，便于定位新的返回格式。

---

## 6. AI API 限流（429）

### 问题

Agnes API 返回 HTTP 429 Too Many Requests。

### 解决

`publish.cjs` 的 `generateArticle` 已内置 3 次重试，限流时退避等待 10s → 20s → 30s：

```javascript
for (let attempt = 0; attempt < 3; attempt++) {
  try {
    const result = await generateArticleStream(url, payload, aiConfig, idleTimeoutMs);
    if (result && result.rateLimited) {
      const wait = 10 * (attempt + 1);   // 10s → 20s → 30s
      log(`API 限流(429)，等待 ${wait}s 后重试...`, 'WARN', 'AI');
      await new Promise(r => setTimeout(r, wait * 1000));
      continue;
    }
    return result;
  } catch (err) {
    if (attempt < 2) {
      await new Promise(r => setTimeout(r, 5000));   // 其它异常固定等 5s
    } else {
      throw err;
    }
  }
}
```

注意限流与其它异常的退避策略不同：429 是递增退避，其它异常固定 5s。

---

## 7. 定时任务未生效

### 问题

启动了 `scheduler.cjs` 但到点没有发文。

### 排查步骤

```bash
# 1. 检查调度进程是否还活着（PID 记录在 publisher/scheduler.pid）
cat publisher/scheduler.pid

# 2. 检查调度日志（含 30 秒心跳，可判断进程是否卡死）
ls publisher/logs/
tail -50 publisher/logs/scheduler.log

# 3. 确认执行时间配置
node -e "console.log(require('./config.json').publisher.scheduleTime)"

# 4. 绕过定时，立即执行一次验证链路
node scripts/scheduler.cjs --once
```

### 常见原因

- 前台启动的进程随终端关闭而退出 → 用 `nohup ... &` 或系统级任务计划
- `scheduleTime` 配置与预期时区不符 → 日志 INIT 行会打印实际生效的 `scheduleTime` 和 `timezone`
- 调度器活着但子进程失败 → 看 `publisher/logs/` 下当次发文日志，而非只看 scheduler.log

---

## 8. 沙箱重置后文件丢失

### 问题

新会话中调度进程丢失，定时任务不再执行。

### 原因

- `/sandbox/workspace/` 跨会话持久化 ✅
- `~`（home 目录）不持久化 ❌
- 环境变量不持久化 ❌
- 后台进程不跨会话存活 ❌（调度器需要重新拉起）

### 解决

每次新会话执行恢复脚本，它会校验文件与配置并给出启动方式：

```bash
bash scripts/enable.sh
```

然后按提示重新拉起调度器，例如后台常驻：

```bash
nohup node scripts/scheduler.cjs >> publisher/logs/scheduler.log 2>&1 &
```

IMA 凭证由平台环境变量自动提供，无需额外恢复。

---

## 9. state.json 数据不一致

### 问题

修改了 kbMap 路由后，已发布的文章记录中 kb_name 显示旧的错误路由。

### 原因

state.json 记录的是**发布时**的路由信息，修改 kbMap 后历史记录不会自动更新。

### 解决

历史记录中的 `kb_name` 标注为 `（旧路由，改版前）` 以示区别。新发布的文章会使用正确的路由。无需修改历史记录。

---

## 10. 文章标题文件名安全化

### 问题

文章标题包含特殊字符（如冒号、引号），作为文件名时出错。

### 解决

```python
safe_title = "".join(c for c in topic["title"] if c.isalnum() or c in "一二三四五六七八九十")[:30]
```

只保留字母数字和中文数字，截取前 30 个字符作为文件名。
