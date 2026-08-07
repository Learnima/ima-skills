---
name: nbder-ima-publisher
version: 2.0.0
description: IMA 知识号自动运营系统。从选题池设计 → AI 文章生成 → 按分类路由发布到对应知识号 → 定时调度每日执行，全流程自动化。支持多知识号分类路由、状态管理、断点续发、沙箱恢复、跨平台定时调度。当用户说「自动发知识号」「IMA 自动运营」「知识号定时发文」「帮我经营知识号」时触发。不适用于：手动单篇发文（用 ima-knowledge 或 ima-note）、公众号文章（用 wechat-article）。
requires:
  env:
    - AI_API_KEY
---

# IMA 知识号自动运营系统

一句话：**你只需要提供选题方向，系统每天自动写一篇、发一篇到你的 IMA 知识号。**

## 为什么需要这个技能

IMA 知识号 = 公开订阅知识库（type=1004）。经营知识号需要持续产出内容，但人工写文章+手动发布极其耗时。本技能把整个流程自动化：

- ✅ 选题池驱动（34 个主题模板，可自定义扩展）
- ✅ AI 自动生成 Markdown 文章（可插拔：Agnes / OpenAI / DeepSeek / 任何 OpenAI 兼容 API）
- ✅ 按文章分类自动路由到对应知识号
- ✅ 跨平台定时调度（Node.js 定时器，替代 cron，支持 Windows/macOS/Linux）
- ✅ 状态管理（断点续发、跳过当天、防止重复）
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
# - kbMap: 知识号分类路由（category → kb_id + kb_name）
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
Step 0  环境准备      ── 配置 AI API Key + 知识号 kb_id
Step 1  发现知识号    ── publish.cjs --list-kb 查询知识号列表
Step 2  选题池设计    ── 按业务方向设计 publisher/topics.json
Step 3  分类路由映射  ── config.json 的 publisher.kbMap
Step 4  自动发文      ── publish.cjs：选题 → AI生成 → 发布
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
    "kbMap": {
      "企业微信":     { "kbId": "YOUR_KB_ID", "kbName": "企业微信架构师" },
      "WorkBuddy":   { "kbId": "YOUR_KB_ID", "kbName": "WorkBuddy 架构师" },
      "一人OPC孵化":  { "kbId": "YOUR_KB_ID", "kbName": "OPC运营架构师" },
      "AI赋能办公":   { "kbId": "YOUR_KB_ID", "kbName": "OpenClaw 架构师" },
      "效率工具":     { "kbId": "YOUR_KB_ID", "kbName": "OpenClaw 架构师" }
    },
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
| `kbMap` | 分类路由：`category → {kbId, kbName}` |
| `topicsFile` | 选题池文件路径 |
| `stateFile` | 状态文件路径 |
| `scheduleTime` | 每日执行时间（HH:MM） |

## CLI 命令参考

### publish.cjs — 发文

```bash
node scripts/publish.cjs                  # 执行今日发文
node scripts/publish.cjs --dry-run       # 预览不发布
node scripts/publish.cjs --status         # 查看发布状态
node scripts/publish.cjs --list-kb        # 列出知识号
node scripts/publish.cjs --index 5        # 指定主题索引
node scripts/publish.cjs --reset          # 重置状态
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
  "max_tokens": 4096
}
```

重试策略：429 限流时等待 `10 × (attempt+1)` 秒，最多 3 次。

## 状态管理

`publisher/publisher-state.json` 记录发布进度：

```json
{
  "last_index": 0,
  "last_date": "2026-08-07",
  "published": [
    {
      "date": "2026-08-07",
      "title": "文章标题",
      "category": "分类",
      "kb_name": "知识号名称",
      "note_id": "笔记ID",
      "article_file": "本地文章路径"
    }
  ]
}
```

轮转逻辑：`next_index = (last_index + 1) % len(topics)`，发完一轮自动从头开始。

## 文件结构

```
ima-publisher-skill/
├── SKILL.md                      # 本文档
├── README.md                     # 项目介绍
├── CHANGELOG.md                  # 更新日志
├── config.json                   # 统一配置
├── scripts/
│   ├── publish.cjs               # 主脚本：选题 → AI生成 → 发布
│   ├── scheduler.cjs             # 定时调度器（替代 cron）
│   └── enable.sh                 # 沙箱恢复脚本
├── lib/
│   ├── ima-sdk.cjs               # IMA SDK（ImaClient + 知识库 API）
│   └── ima-logger.cjs            # 日志模块
├── publisher/
│   ├── topics.example.json       # 选题池模板（34 主题）
│   ├── publisher-state.json      # 发布状态（自动维护）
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

在 `publisher/topics.json` 的 `topics` 数组追加条目：

```json
{
  "category": "已有分类或新分类",
  "title": "新文章标题",
  "prompt": "详细的写作指令..."
}
```

> 新增分类记得同步更新 `config.json` 的 `publisher.kbMap`。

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

### Token 过期

```
[ERROR] 600001 TokenExpired
```

**解决**：在 ima.copilot 项目中运行 `node auto-refresh-cookie.cjs --apply`

### 登录过期

```
[ERROR] 41 LoginExpired
```

**解决**：在 IMA 客户端重新登录

### AI API 限流

```
[WARN] API 限流(429)，等待 10s 后重试...
```

**解决**：系统会自动重试（最多 3 次），无需人工干预

### 更多问题

详见 [`references/troubleshooting.md`](./references/troubleshooting.md)

## License

MIT
