---
name: nbder-ima-publisher
description: IMA 知识号自动运营系统。从选题池设计 → AI 文章生成 → 按知识库路由发布 → 定时调度每日执行，全流程自动化。支持多创作者/多知识库/多板块四层架构、OpenAPI 与 cookie 双凭证共存、流式生成、按知识库独立轮转、状态管理、断点续发、沙箱恢复、跨平台定时调度。当用户说「自动发知识号」「IMA 自动运营」「知识号定时发文」「帮我经营知识号」时触发。不适用于：手动单篇发文（用 ima-knowledge 或 ima-note）、公众号文章（用 wechat-article）。
metadata:
  version: 2.1.2
  requires:
    env:
      - AI_API_KEY
---

# IMA 知识号自动运营系统

一句话：**你只需要提供选题方向，系统每天自动写一篇、发一篇到你的 IMA 知识号。**

## 为什么需要这个技能

IMA 知识号 = 公开订阅知识库（type=1003）。经营知识号需要持续产出内容，但人工写文章+手动发布极其耗时。本技能把整个流程自动化：

- ✅ 选题池驱动（四层架构：创作者 → 知识库 → 板块 → 选题，可自定义扩展）
- ✅ AI 自动生成 Markdown 文章（流式 SSE，可插拔：Agnes / OpenAI / DeepSeek / 任何 OpenAI 兼容 API）
- ✅ 多知识库独立轮转（每个知识库独立游标，互不干扰）
- ✅ 双凭证共存（OpenAPI 凭证 + cookie 登录态，按 publishMode 分派）
- ✅ 跨平台定时调度（Node.js 定时器，替代 cron，支持 Windows/macOS/Linux）
- ✅ 状态管理（按知识库分桶、断点续发、跳过当天、防止重复）
- ✅ 详细日志（4 级日志 + 上下文标签 + 文件输出）
- ✅ 沙箱恢复（一键重建环境）

## 快速开始

### 1. 拉取 Skill

```bash
git clone https://cnb.cool/cnbll/self-dev/ima-publisher-skill.git
cd ima-publisher-skill
```

### 2. 配置

```bash
# 复制配置模板
cp config.json.example config.json

# 编辑 config.json 的 publisher 段：
# - ai.apiKey: 你的 AI API Key（Agnes/OpenAI/DeepSeek 等）
# - openapi.clientId/apiKey: IMA OpenAPI 凭证（推荐，不依赖 cookie）
# - publishMode: 全局默认发布模式（openapi/cookie/auto）
```

### 2b. 设计选题池

编辑 `publisher/topics.json`，按四层结构填入创作者、知识库、板块和选题（参考 `topics.example.json`）：

```json
{
  "schemaVersion": 2,
  "creators": [
    {
      "id": "creator-a", "name": "创作者A", "instance": "",
      "knowledgeBases": [
        {
          "kbId": "你的知识号kb_id", "kbName": "知识号名称",
          "publishMode": "openapi",
          "sections": [{ "name": "板块", "topics": [{ "title": "标题", "prompt": "写作指令" }] }]
        }
      ]
    }
  ]
}
```

### 3. 获取知识号 kb_id

```bash
node scripts/publish.cjs --list-kb
```

### 4. 预览测试

```bash
node scripts/publish.cjs --dry-run
```

### 5. 启动定时调度

```bash
node scripts/scheduler.cjs
```

**完成！** 系统每天 10:00 自动发文。

## 全景流程

```
Step 0  环境准备      ── 配置 AI API Key + OpenAPI 凭证（或 cookie 登录态）
Step 1  发现知识号    ── publish.cjs --list-kb 查询知识号列表
Step 2  选题池设计    ── 按四层架构设计 publisher/topics.json（创作者→知识库→板块→选题）
Step 3  发布模式      ── topics.json 内嵌 publishMode（openapi/cookie/auto），无需 kbMap
Step 4  自动发文      ── publish.cjs：遍历知识库 → 选题 → AI流式生成 → 发布
Step 5  定时任务      ── scheduler.cjs：Node.js 定时器（跨平台）
Step 6  沙箱恢复      ── enable.sh 一键重建环境
```

## 配置详解（config.json）

```json
{
  "publisher": {
    "ai": {
      "apiBaseUrl": "https://apihub.agnes-ai.com/v1",
      "apiKey": "YOUR_AI_API_KEY",
      "model": "agnes-2.0-flash"
    },
    "publishMode": "openapi",
    "openapi": {
      "clientId": "YOUR_OPENAPI_CLIENT_ID",
      "apiKey": "YOUR_OPENAPI_API_KEY"
    },
    "kbMap": {},
    "topicsFile": "publisher/topics.json",
    "stateFile": "publisher/publisher-state.json",
    "scheduleTime": "10:00"
  }
}
```

| 字段 | 说明 |
|------|------|
| `ai.apiBaseUrl` | OpenAI 兼容 API 端点 |
| `ai.apiKey` | AI API Key（也可用环境变量 `AI_API_KEY` 或 `AGNES_API_KEY`） |
| `ai.model` | AI 模型名称 |
| `publishMode` | 全局默认发布模式：`openapi` / `cookie` / `auto`（可被 topics.json 单库覆盖） |
| `openapi.clientId` | IMA OpenAPI Client ID（也可用环境变量 `IMA_OPENAPI_CLIENTID`） |
| `openapi.apiKey` | IMA OpenAPI API Key（也可用环境变量 `IMA_OPENAPI_APIKEY`） |
| `kbMap` | 旧 v1 扁平路由，v2 已内嵌到 topics.json，留空即可 |
| `topicsFile` | 选题池文件路径 |
| `stateFile` | 状态文件路径 |
| `scheduleTime` | 每日执行时间（HH:MM） |

### 发布模式（publishMode）

| 模式 | 鉴权 | 依赖 | 说明 |
|------|------|------|------|
| `openapi` | client_id + api_key | ima_api.cjs（来自 nbder-ima-skill） | 不依赖 cookie，长期稳定，推荐 |
| `cookie` | IMA 登录态 cookie | captured-qa-request.json + instances/ | 原有方式，需 token 有效 |
| `auto` | 先 openapi，失败降级 cookie | 两者都要配 | 容错最强 |

> publishMode 可在 config.json 全局设置，也可在 topics.json 的 `knowledgeBases[].publishMode` 单库覆盖。

## CLI 命令参考

### publish.cjs — 发文

```bash
node scripts/publish.cjs                  # 执行今日发文（遍历所有知识库）
node scripts/publish.cjs --dry-run       # 预览不发布
node scripts/publish.cjs --status         # 查看发布状态（按知识库分组）
node scripts/publish.cjs --list-kb        # 列出知识号
node scripts/publish.cjs --kb <kbId>      # 仅处理指定知识库
node scripts/publish.cjs --index 5        # 指定主题索引（需配合 --kb）
node scripts/publish.cjs --reset          # 重置状态（配合 --kb 只重置指定库）
node scripts/publish.cjs --verbose        # DEBUG 日志
node scripts/publish.cjs --config <path>  # 指定配置文件
```

### scheduler.cjs — 定时调度

```bash
node scripts/scheduler.cjs                 # 启动持续调度（每天 10:00）
node scripts/scheduler.cjs --time 09:30    # 指定时间
node scripts/scheduler.cjs --once           # 立即执行一次后退出
node scripts/scheduler.cjs --status         # 查看调度状态
node scripts/scheduler.cjs --verbose        # DEBUG 日志
```

## 提示词模板

### System Prompt（AI 角色设定）

```
你是一位资深的办公效率和企业数字化领域的专栏作者，擅长写实用、接地气的教程文章。
你的文章风格：通俗易懂、干货满满、有具体操作步骤、有真实案例。
输出格式为 Markdown，包含标题（#）、小标题（##）、列表、加粗等格式。
不要在文章末尾添加免责声明或编者按等额外内容。
```

### User Prompt（文章生成指令）

```
请写一篇文章，标题为《{topic.title}》，所属栏目：{topic.category}。

写作要求：
{topic.prompt}

直接输出 Markdown 正文，开头用 # 标题。
```

### AI 调用参数

```json
{
  "model": "agnes-2.0-flash",
  "temperature": 0.8,
  "max_tokens": 32768,
  "stream": true
}
```

- **max_tokens**：32768，一步到位覆盖到 2 万字长文（模型按 prompt 实际产出，不会因上限放宽而多写）
- **流式 SSE**：逐块接收 `delta.content`，避免长文生成触发网关 504 超时
- **空闲超时**：默认 120s 无新数据则中断（可配置 `ai.streamIdleTimeoutMs`），给长文生成中的思考停顿留缓冲
- 重试策略：429 限流/502/空响应时自动重试，最多 3 次

## 状态管理

`publisher/publisher-state.json` 按**知识库 ID 分桶**记录发布进度（各库独立游标）：

```json
{
  "schemaVersion": 2,
  "byKb": {
    "YIP4vFM...": {
      "last_index": 0,
      "last_date": "2026-08-09",
      "published": [
        {
          "date": "2026-08-09",
          "title": "文章标题",
          "category": "板块名称",
          "kb_name": "知识库名称",
          "note_id": "笔记ID",
          "article_file": "本地文章路径"
        }
      ]
    },
    "lYSsTMm...": {
      "last_index": -1,
      "last_date": "",
      "published": []
    }
  }
}
```

轮转逻辑：每个知识库独立 `next_index = (last_index + 1) % len(topics)`，发完一轮自动从头开始。多知识库互不干扰。

## 文件结构

```
ima-publisher-skill/
├── SKILL.md                      # 本文档
├── README.md                     # 项目介绍
├── CHANGELOG.md                  # 更新日志
├── config.json                   # 统一配置
├── scripts/
│   ├── publish.cjs               # 主脚本：选题 → AI流式生成 → 发布
│   ├── scheduler.cjs             # 定时调度器（替代 cron）
│   ├── test-callImaApi.cjs       # callImaApi 单元测试
│   └── enable.sh                 # 沙箱恢复脚本
├── lib/
│   ├── ima-sdk.cjs               # IMA SDK（ImaClient + 知识库 API）
│   └── ima-logger.cjs            # 日志模块
├── publisher/
│   ├── topics.example.json       # 选题池模板（四层架构示例）
│   ├── topics.json               # 实际选题池
│   ├── publisher-state.json      # 发布状态（按知识库分桶，自动维护）
│   ├── articles/                 # 已生成文章本地副本
│   └── logs/                     # 运行日志
└── references/
    ├── workflow-review.md        # 工作流复盘
    ├── kb-configuration.md       # 知识号配置指南
    ├── troubleshooting.md        # 排障指南
    └── error-codes.md            # 错误码字典
```

## 自定义指南

### 更换 AI 模型

编辑 `config.json` 的 `publisher.ai` 段：

```json
{
  "ai": {
    "apiBaseUrl": "https://api.openai.com/v1",
    "apiKey": "sk-xxx",
    "model": "gpt-4o"
  }
}
```

### 添加新主题

`publisher/topics.json` 采用 **创作者 → 知识库 → 板块 → 选题** 四层结构（schema v2）。在对应知识库的 `sections[].topics` 数组追加条目：

```json
{
  "schemaVersion": 2,
  "creators": [
    {
      "id": "creator-a",
      "name": "创作者A",
      "instance": "",
      "knowledgeBases": [
        {
          "kbId": "知识库ID",
          "kbName": "知识库名称",
          "publishMode": "openapi",
          "sections": [
            {
              "name": "板块名称",
              "topics": [
                {
                  "title": "新文章标题",
                  "prompt": "详细的写作指令..."
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

**层级说明**：

| 层级 | 字段 | 作用 |
|------|------|------|
| 创作者 | `creators[]` | 每个创作者一个 instance（对应 IMA 客户端多账号） |
| 知识库 | `knowledgeBases[]` | 内嵌 kbId/kbName/publishMode，路由不再依赖 kbMap |
| 板块 | `sections[]` | 知识库内的内容分组，拍平后按顺序轮转 |
| 选题 | `topics[]` | 具体文章标题 + 写作指令 |

**新增知识库**：在 `knowledgeBases` 数组追加条目，填入 kbId/kbName/publishMode。
**新增创作者**：在 `creators` 数组追加条目，填入 instance（多账号登录态）。

> v2 起，知识库路由已内嵌到 topics.json，无需配置 `config.json` 的 `publisher.kbMap`。

### 修改发文时间

编辑 `config.json` 的 `publisher.scheduleTime`：

```json
{
  "publisher": {
    "scheduleTime": "09:30"
  }
}
```

或启动 scheduler 时指定：`node scripts/scheduler.cjs --time 09:30`

### Windows 任务计划程序

```powershell
schtasks /create /tn "IMA-AutoPost" /tr "node C:\path\to\scripts\scheduler.cjs --once" /sc daily /st 10:00
```

## 故障排查

### Token 过期（cookie 模式）

```
[ERROR] 600001 TokenExpired
```

**解决**：
- 切换到 `publishMode: "openapi"`（推荐，不依赖 cookie）
- 或在 ima.copilot 项目中运行 `node auto-refresh-cookie.cjs --apply`

### 登录过期（cookie 模式）

```
[ERROR] 41 LoginExpired
```

**解决**：在 IMA 客户端重新登录

### OpenAPI 凭证未配置

```
[ERROR] OpenAPI 凭证未配置（publisher.openapi.clientId/apiKey 或环境变量 IMA_OPENAPI_CLIENTID/APIKEY）
```

**解决**：在 config.json 的 `publisher.openapi` 填入 clientId/apiKey，或设置环境变量

### AI 生成流式空响应

```
[WARN] 流式响应未解析到任何内容，重试...
```

**解决**：系统自动重试（最多 3 次），通常重试后成功；若持续失败检查 AI 端点是否正常

### AI API 限流

```
[WARN] API 限流(429)，等待 10s 后重试...
```

**解决**：系统会自动重试（最多 3 次），无需人工干预

### 更多问题

详见 [`references/troubleshooting.md`](./references/troubleshooting.md)

## License

MIT
