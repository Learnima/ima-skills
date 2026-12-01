# IMA 知识号自动运营 Skill（ima-publisher）

![Org](https://img.shields.io/badge/org-cnbll%2Fself--dev-blue)
![Version](https://img.shields.io/badge/version-2.1.2-green)

> 你只需要提供选题方向，系统每天自动写一篇、发一篇到你的 IMA 知识号，零人工干预。

IMA 知识号（即公开订阅知识库 type=1003）持续产出内容很耗时。本 Skill 把「选题 → AI 生成 → 分类路由 → 定时发布」整条链路自动化，支持多知识号分类路由、状态管理、断点续发、跨平台定时调度、沙箱恢复。

## ✨ 功能特性

- **选题池驱动**：JSON 配置 34 个主题模板（可自定义扩展），系统按天轮转
- **AI 自动成文**：可插拔 AI 提供商（Agnes / OpenAI / DeepSeek / 任何 OpenAI 兼容 API），含 429 重试
- **多知识号分类路由**：文章按分类自动路由到对应知识号
- **跨平台定时调度**：Node.js 定时器替代 cron，支持 Windows/macOS/Linux
- **断点续发**：记录发布进度，同日跳过、防重复、发完一轮自动循环
- **详细日志**：4 级日志（DEBUG/INFO/WARN/ERROR）+ 上下文标签 + 文件输出
- **沙箱恢复**：`enable.sh` 一键重建环境（无需重配凭证）
- **错误码处理**：118 个错误码字典，智能提示修复方案

## 📦 仓库结构

```
ima-publisher-skill/
├── SKILL.md                      # 完整工作流文档（7 步 + 提示词模板 + 配置说明）
├── README.md                     # 本文件
├── CHANGELOG.md                  # 更新日志
├── config.json                   # 统一配置（AI + 知识号路由 + 调度时间）
├── scripts/
│   ├── publish.cjs               # 主脚本：选题 → AI 生成 → 发布
│   ├── scheduler.cjs             # 定时调度器（替代 cron）
│   └── enable.sh                 # 沙箱恢复脚本
├── lib/
│   ├── ima-sdk.cjs               # IMA SDK（ImaClient + 知识库 API）
│   └── ima-logger.cjs            # 日志模块
├── publisher/
│   ├── topics.example.json       # 选题池模板（34 主题，5 大分类）
│   ├── publisher-state.json      # 发布状态（自动维护）
│   ├── articles/                 # 已生成文章本地副本
│   └── logs/                     # 运行日志
└── references/
    ├── workflow-review.md        # 工作流复盘（每步提示词、关键决策、数据流）
    ├── kb-configuration.md       # 知识号配置指南（API 调用、kbMap 设置）
    ├── troubleshooting.md        # 踩坑记录 & 排障（10+ 已解决问题）
    └── error-codes.md            # 错误码字典
```

## 🚀 快速开始

### 1. 拉取 Skill

```bash
git clone https://cnb.cool/nbder/learnima/nbder-ima-publisher-skill.git
cd ima-publisher-skill
```

### 2. 配置

```bash
cp config.json.example config.json
# 编辑 config.json，填入 ai.apiKey 和 kbMap 中的 kb_id
```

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
      "AI赋能办公":   { "kbId": "YOUR_KB_ID", "kbName": "OpenClaw 架构师" }
    },
    "scheduleTime": "10:00"
  }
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

## 📋 工作流全景（7 步）

```
Step 0  环境准备      ── 配置 AI API Key + 知识号 kb_id
Step 1  发现知识号    ── publish.cjs --list-kb 查询知识号列表
Step 2  选题池设计    ── 按业务方向设计 publisher/topics.json
Step 3  分类路由映射  ── config.json 的 publisher.kbMap
Step 4  自动发文      ── publish.cjs：选题 → AI生成 → 发布
Step 5  定时任务      ── scheduler.cjs：Node.js 定时器（跨平台）
Step 6  沙箱恢复      ── enable.sh 一键重建环境
```

详细文档见 [`SKILL.md`](./SKILL.md)。

## 📊 内置选题池（示例）

默认 34 个主题，覆盖 5 大分类：

| 分类 | 数量 | 路由到 |
|------|------|--------|
| 企业微信 | 9 | 企业微信架构师 |
| WorkBuddy | 7 | WorkBuddy 架构师 |
| 一人OPC孵化 | 9 | OPC运营架构师 |
| AI赋能办公 | 4 | OpenClaw 架构师 |
| 效率工具 | 5 | OpenClaw 架构师 |

## 🔧 自定义指南

### 更换 AI 模型

编辑 `config.json` 的 `publisher.ai` 段，支持任何 OpenAI 兼容 API：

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

在 `publisher/topics.json` 的 `topics` 数组追加条目。**新增分类需同步更新 `config.json` 的 `publisher.kbMap`。**

### 修改发文频率

编辑 `config.json` 的 `publisher.scheduleTime`，或启动时指定：

```bash
node scripts/scheduler.cjs --time 09:30
```

### Windows 任务计划程序

```powershell
schtasks /create /tn "IMA-AutoPost" /tr "node C:\path\to\scripts\scheduler.cjs --once" /sc daily /st 10:00
```

## 📈 状态管理

`publisher/publisher-state.json` 记录进度，确保断点续发：

```json
{
  "last_index": 0,
  "last_date": "2026-08-07",
  "published": [
    { "date": "...", "title": "...", "category": "...", "kb_name": "...", "note_id": "...", "article_file": "..." }
  ]
}
```

轮转逻辑：`next_index = (last_index + 1) % len(topics)`，发完一轮自动从头开始。

## 🐛 排障

常见问题（token 过期、认证失效、分页遗漏、限流等）均已记录在 [`references/troubleshooting.md`](./references/troubleshooting.md)，共 10+ 已解决问题。

## 📚 相关文档

- [SKILL.md](./SKILL.md) — 完整工作流与提示词模板
- [references/workflow-review.md](./references/workflow-review.md) — 工作流复盘（每步提示词、关键决策）
- [references/kb-configuration.md](./references/kb-configuration.md) — 知识号配置指南
- [references/troubleshooting.md](./references/troubleshooting.md) — 踩坑 & 排障
- [references/error-codes.md](./references/error-codes.md) — 错误码字典

## ❓ FAQ

### 如何生成更长的文章（超过 8192 tokens）？

当前 `max_tokens` 已设为 32768，足够 2 万字长文。如需进一步调整：

| 参数 | 位置 | 当前值 | 调整建议 | 说明 |
|------|------|--------|---------|------|
| `max_tokens` | publish.cjs `generateArticle` | 32768 | 按需调小（8192=5千字 / 16384=1万字） | 输出上限，必须 ≥ 文章实际 tokens |
| `streamIdleTimeoutMs` | config.json `ai` 段（可选） | 120000 | 150000+ | 文章越长生成越慢，空闲超时相应放宽 |

**估算参考**：中文 1 字 ≈ 1.5 tokens

| 目标字数 | 估算 tokens | 建议 max_tokens |
|---------|------------|----------------|
| 5000 字 | ~7500 | 8192（当前默认） |
| 10000 字 | ~15000 | 16384 |
| 20000 字 | ~30000 | 32768 |

> 注意：`max_tokens` 是允许上限，不是固定消耗。模型按 prompt 要求产出，不会因上限放宽而多写。

### 模型上下文窗口升级后需要改代码吗？

**不需要**。上下文窗口控制的是"能接收多少输入"，与 `max_tokens`（输出上限）是两个独立参数。模型侧窗口升级对代码透明，无需任何调整。

唯一需要手动调整的场景：你想生成**更长的文章**——这是你自己对内容长度的需求变化，与模型窗口升级无关。

### OpenAPI 凭证和 cookie 登录态有什么区别？

| 维度 | OpenAPI 凭证 | cookie 登录态 |
|------|-------------|-------------|
| 鉴权 | client_id + api_key | IMA 客户端 cookie |
| 依赖 | ima_api.cjs（来自 nbder-ima-skill） | captured-qa-request.json + instances/ |
| 过期处理 | 凭证到期需更换 | token 过期可自动刷新（需 IMA 客户端运行） |
| 推荐度 | ⭐ 推荐，长期稳定 | 原有方式，需 token 有效 |

通过 `publishMode` 配置：`openapi`（纯 OpenAPI）/ `cookie`（纯 SDK）/ `auto`（先 openapi 失败降级 cookie）。

## 📄 License

MIT — 自由使用、修改、分发。
