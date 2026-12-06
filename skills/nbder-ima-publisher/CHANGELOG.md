# 更新日志 (Changelog)

## [2.1.2] - 2026-12-02

### 变更 (Changed)

- 跟随基础技能改名：默认 `ima_api.cjs` 路径优先 `~/.trae-cn/skills/nbder-ima-skill/`，旧 `ima-skill` 目录仅作过渡回退；凭证提示与文档同步。客户端只需安装 `nbder-ima-skill`，无需另装腾讯官方包。

---

## [2.1.1] - 2026-12-02

### 修复 (Fixed)

- **preFlightChecks 的凭证判断与真实调用对齐**：openapi/auto 模式不再要求 `publisher.openapi.clientId/apiKey` 或环境变量必须显式存在。新增 `lib/ima-credentials.cjs`，直接复用 `ima_api.cjs` 导出的 `loadCredentials()`（显式凭证 → 环境变量 → `~/.config/ima/config` 多 profile → 旧式单文件），同样不发网络请求。此前只要凭证配在 `~/.config/ima/config`，真实调用能成功、前置检查却直接拒绝
- ima_api.cjs 加载失败或解析不到凭证时，错误信息带上具体原因，而不是笼统的「凭证未配置」

### 变更 (Changed)

- **SKILL.md frontmatter 合规**：`version` / `requires` 移入 `metadata`，通过 skill-creator 的 `quick_validate.py`（Agent Skills 规范顶层只允许 name / description / license / allowed-tools / metadata / compatibility）
- **知识库 ID 须用 OpenAPI 新格式**：IMA OpenAPI 现只接受 `ima_kb_XXXXXXXX`，2026-08 前保存的 base64 式 kbId 会返回 `220004`，openapi 模式会因此失败。排查与自动重解析可用同级技能 `nbder-ima-kb-ops` 的 `node scripts/summary.cjs`

### 新增 (Added)

- `scripts/test-ima-credentials.cjs`：凭证可解析性判断的 8 个离线用例

---

## [2.1.0] - 2026-08-09

### 新增 (Added)

- **四层架构**：topics.json 升级为 `创作者 → 知识库 → 板块 → 选题` 层级结构（schema v2），知识库路由内嵌，不再依赖 kbMap
- **按知识库独立轮转**：每个知识库独立游标、独立当天去重，多知识库互不干扰
- **流式 SSE 生成**：generateArticle 改为 `stream: true`，逐块接收 `delta.content`，根治长文网关 504 超时；空闲超时 120s 防卡死
- **OpenAPI 凭证发布**：新增 `publishViaOpenapi` 函数，通过 ima_api.cjs 走 client_id + api_key 鉴权，不依赖 cookie 登录态
- **双凭证共存**：`publishMode` 三模式分派 — `openapi`（纯 OpenAPI）/ `cookie`（纯 SDK）/ `auto`（先 openapi 失败降级 cookie）
- **CLI 新增 `--kb <kbId>`**：仅处理指定知识库；`--status` 按知识库分组展示；`--reset --kb` 单库重置
- **callImaApi 单元测试**：`scripts/test-callImaApi.cjs`，6 场景覆盖正常/业务错误/程序错误/非JSON/超时/空stderr
- **状态分桶**：publisher-state.json 改为 `{ schemaVersion: 2, byKb: { "<kbId>": {...} } }`，各库独立游标
- **SKILL.md 全面更新**：四层架构、发布模式表、流式参数、按知识库状态、故障排查新增 OpenAPI/流式空响应

### 修复 (Fixed)

- **callImaApi 异常捕获**：execFileSync 非 0 退出时从 `err.stderr` 解析程序级错误（缺凭证/网络错误），提取 code/msg；非 JSON 回退原始文本
- **preFlightChecks 前置校验**：openapi/auto 模式在 AI 生成前校验凭证与脚本路径，避免浪费生成成本
- **execFileSync 超时保护**：加 30s timeout，超时单独标注，防止服务端挂起卡死主流程

### 变更 (Changed)

- **max_tokens**：4096 → 32768（一步到位），实测 15848 字符长文未截断（≈10500 tokens，远低于上限）
- **streamIdleTimeoutMs**：默认 90s → 120s，实测 20000 字长文生成时首次"思考停顿"会触发 90s 超时，调到 120s 避免误判中断
- **kbMap 降级**：v2 路由已内嵌 topics.json，kbMap 保留为 v1 兼容（留空即可）
- **过时提示更新**：`--list-kb` 和配置缺失提示引导到 topics.json 的 `knowledgeBases[].kbId`

### 移除 (Removed)

- **autopost.py**：旧 Python 脚本已删除，由 Node.js publish.cjs 完全替代

### 验证 (Verified)

- 3 篇真实发布（index 0→1→2），游标推进 0→1→2→3，OpenAPI 链路稳定
- 多知识库遍历：2 库并发，跳过已发库、发布新库，隔离正常
- 长文截断测试：8000 字选题 → 产出 10409 字符，未截断
- 超长文测试：20000 字选题 → 产出 15848 字符（≈10500 tokens），32768 上限下未截断；首次 90s 空闲超时触发重试，调到 120s 后解决
- 超长输入测试：~12000 tokens 输入 → 网关 200 正常返回，未 400、未静默截断

---

## [2.0.0] - 2026-08-07

### 重构 (Refactored)

- **全面重构为 Node.js**：主脚本从 Python (`autopost.py`) 重写为纯 Node.js (`scripts/publish.cjs`)，消除 Python→Node.js 子进程调用，直接调用 IMA SDK
- **统一日志系统**：引入 `ima-logger.cjs` 公共日志模块，支持 4 级日志（DEBUG/INFO/WARN/ERROR）+ 上下文标签 + 文件输出，与 ima-scheduler/ima-cli 风格一致
- **配置外置化**：KB_MAP / AI 配置 / 选题池路径 / 调度时间 全部迁移到 `config.json` 的 `publisher` 段，不再硬编码
- **跨平台定时调度**：新增 `scripts/scheduler.cjs`（纯 Node.js 定时器），替代 Linux cron，支持 Windows/macOS/Linux
- **沙箱恢复简化**：`scripts/enable.sh` 从 crontab 配置简化为文件验证 + 启动提示

### 新增 (Added)

- **CLI 命令**：`--dry-run`（预览不发布）、`--status`（发布状态）、`--list-kb`（列出知识号）、`--index`（指定主题索引）、`--reset`（重置状态）、`--verbose`（DEBUG 日志）、`--config`（指定配置文件）
- **错误码处理**：集成 118 个错误码字典，智能提示修复方案（TokenExpired / LoginExpired / 限流等）
- **前置检查**：发文前自动检查 AI API Key / 选题池非空 / KB_MAP 配置 / token 有效期
- **心跳检测**：scheduler 子进程 30 秒心跳日志，10 分钟超时保护，PID 文件管理
- **SDK 集成**：`lib/ima-sdk.cjs` 封装 IMA API（ImaClient + 知识库管理 + 笔记管理 + MCP 管理）
- **状态增强**：`publisher-state.json` 记录更多元数据（耗时、错误详情、调度器状态）
- **文档**：新增 `references/error-codes.md` 错误码字典

### 变更 (Changed)

- **SKILL.md**：重写为 v2.0.0 完整工作流文档，包含 CLI 命令参考、配置详解、提示词模板
- **README.md**：重写为可发布标准，新增 badges、功能特性列表、项目结构、快速开始指南
- **文件结构**：新增 `lib/`（SDK + Logger）、`publisher/`（articles + logs + state）、`config.json`（统一配置）

### 移除 (Removed)

- **Python 依赖**：不再需要 Python 3 运行时
- **IMA_SKILL_DIR 硬编码**：不再需要 `/sandbox/workspace/.ima-skill` 路径
- **Linux cron 依赖**：不再需要 crontab 命令或系统级 cron 配置
- **沙箱环境变量依赖**：不再需要 `$IMA_OPENAPI_CLIENTID` / `$IMA_OPENAPI_APIKEY`（SDK 自动从 Preferences 解密 token）

---

## [1.0.1] - 2026-07-04

### 首次发布 (Initial Release)

- IMA 知识号自动运营系统。从选题池设计 → AI 文章生成 → 按分类路由发布到对应知识号 → cron 每日定时执行，全流程自动化。支持多知识号分类路由、状态管理、日志记录等
- 完整工作流文档（SKILL.md）
- 参考资源与模板（references/、templates/、scripts/）
- 知识库自动构建流水线配置（.cnb.yml）

---

> 变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/) 规范。
