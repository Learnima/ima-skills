# 更新日志 (Changelog)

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
