---
name: nbder-ima-kb-ops
description: |
  IMA 知识库运营工具箱：只读巡检（重复条目、弱标题、空简介、空文件夹、失效的知识库 ID）+ 知识号运营摘要（发文节奏、选题池进度、停更告警）+ 笔记挂库 + 知识库盘点与补强（盘点 → 找缺口 → 网页补源 → 回读验证）。
  当用户说「巡检知识库」「查知识库重复内容」「找弱标题」「知识号运营周报」「知识库最近怎么样」「停更多久了」「把这篇笔记挂到知识库」「笔记转知识」「盘点知识库」「知识库缺什么」「给知识库补资料」「把这些网页加进知识库并确认入库」「导入后搜不到」时触发；
  publisher 报 220004、openapi 模式发不出去、topics.json 的 kbId 失效、import_urls 报缺参数或导入的条目不见时也用它排查。
  不适用于：笔记读写与文件上传（用 nbder-ima-skill）、每日自动发文（用 nbder-ima-publisher）。
metadata:
  openclaw:
    emoji: '🧭'
    requires: { skills: ['nbder-ima-skill'] }
    primaryEnv: 'IMA_OPENAPI_CLIENTID'
  trigger_keywords:
    - 知识库巡检
    - 查知识库重复
    - 弱标题
    - 知识号运营摘要
    - 运营周报
    - 停更
    - 笔记挂库
    - 笔记转知识
    - 知识库盘点
    - 知识库补强
    - 补资料
    - 网页补源
    - 回读验证
    - 220004
    - kbId 失效
    - import_urls
---

# nbder-ima-kb-ops

一句话：**给 IMA 知识库做"体检 + 运营看板 + 笔记入库 + 盘点补强"的命令行工具，建立在 nbder-ima-skill 之上，不重复实现任何鉴权与 API。**

```
nbder-ima-skill（基础：凭证 / ima_api.cjs / notes / knowledge-base；独立安装，无需官方包）
    └── nbder-ima-kb-ops（本技能）
          ├── scripts/audit.cjs        只读：巡检 → JSON + Markdown
          ├── scripts/summary.cjs      只读：运营摘要 → JSON + Markdown
          ├── scripts/note-to-kb.cjs   写入：新建笔记并挂到知识库（自己写的文章）
          ├── scripts/import-urls.cjs  写入：网页 / 公众号文章批量入库 + 回读验证（别人的网页）
          └── references/enrich.md     盘点与补强的完整规程：验证阶梯、易失败的来源、检索与引用纪律、报告结构
    └── nbder-ima-publisher（可选）：提供 topics.json / publisher-state.json 作为巡检范围与运营数据
```

## 前置条件

1. 已安装 **nbder-ima-skill**（无需再装腾讯官方的 `ima-skills`）并配好凭证（环境变量 / `~/.config/ima/config` 多 profile / 旧式文件均可）。本技能 `require()` 它的 `ima_api.cjs`，凭证、`--profile`、`--debug` 全部沿用。
2. Node.js ≥ 18。
3. 定位 `ima_api.cjs` 的顺序：`IMA_API_SCRIPT` → `IMA_SKILL_DIR` → `~/{.jcode,.claude,.trae-cn,.codex,opencode}/skills/nbder-ima-skill` → 仓库内同级 `../nbder-ima-skill` → cwd。旧目录名 `ima-skill` 仅在过渡期作为回退，新安装一律用新名字。找不到时错误信息会列出所有尝试过的路径。
4. 巡检 publisher 的知识库、或生成运营摘要时，需要同级有 `nbder-ima-publisher/`（或用 `IMA_PUBLISHER_DIR` 指定目录）。只用 `--kb` / `--kb-name` / `--note-id` 时不依赖它。

## 模块决策表

| 用户意图 | 脚本 | 读/写 | 典型命令 |
| --- | --- | --- | --- |
| 巡检、查重、弱标题、空简介、空文件夹、根目录堆积 | `audit.cjs` | 只读 | `node scripts/audit.cjs --publisher --recurse` |
| 运营周报、发文节奏、停更、选题池进度、知识库成员数 | `summary.cjs` | 只读 | `node scripts/summary.cjs --days 7` |
| 把笔记/会话/文章挂到知识库、笔记转知识 | `note-to-kb.cjs` | **写入** | `node scripts/note-to-kb.cjs --file draft.md --kb-name "知识号名"` |
| 盘点知识库、找缺口、逐文件夹看条目 | `audit.cjs --recurse` + `get_knowledge_list` | 只读 | `node scripts/audit.cjs --kb-name "知识库名" --recurse`，再按文件夹列条目 |
| 给知识库补网页 / 公众号文章，并确认入库 | `import-urls.cjs` | **写入** | `node scripts/import-urls.cjs --kb-name "知识库名" --folder "文件夹名" --file urls.txt --dry-run` |
| 导入的条目不见了 / 搜不到 / 要复查 | `import-urls.cjs --reverify` | 只读 | `node scripts/import-urls.cjs --reverify reports/enrich.json --wait 600` |
| publisher 报 220004 / openapi 发不出去 | `summary.cjs` → 再看「建议动作」 | 只读 | 同运营摘要；失效的 kbId 会被自动解析成新 ID |

易混淆场景：

| 用户说的 | 实际要做 | 不要 |
| --- | --- | --- |
| "把这篇文章发到知识号" | `note-to-kb.cjs`（建笔记 + 挂库） | 不要用 nbder-ima-skill 的 `import_urls`（那是收藏别人的网页） |
| "把这个网页收进知识库" | `import-urls.cjs`（一条或多条都行，自带回读验证） | 不要为了转存网页正文去用 `note-to-kb.cjs`，除非源站 IMA 抓不到（见 `references/enrich.md` 第 3 节） |
| "每天自动发一篇" | 交给 `nbder-ima-publisher` | 本技能不负责定时 |
| "知识库有多少重复" | `audit.cjs`，结果只给建议 | 不要自动删除/合并任何条目 |
| "帮我巡检所有知识库" | 先问是 publisher 里的还是账号下全部（`--all`）；账号有几百个库时 `--all` 要配合 `--max-kb` | 不要默认全量扫描 |

## audit.cjs — 知识库巡检（只读）

```bash
node scripts/audit.cjs                                  # 默认 = --publisher：巡检 topics.json 里的全部知识库
node scripts/audit.cjs --kb ima_kb_xxxxxxxx [--kb ...]  # 指定 ID
node scripts/audit.cjs --kb-name "AI漫剧知识库集中营"    # 按名称精确匹配
node scripts/audit.cjs --all --max-kb 20                # 账号下前 20 个
node scripts/audit.cjs --recurse --max-depth 2          # 连子文件夹
node scripts/audit.cjs --save reports/audit             # 写 reports/audit.json + reports/audit.md
node scripts/audit.cjs --json                           # stdout 只出 JSON
node scripts/audit.cjs --fail-on high                   # 有 high 时退出码 2（定时任务告警）
```

规则（`--ignore-rule <rule>` 可忽略，`--min-title-len` 调阈值）：

| 规则 | 严重度 | 判定 |
| --- | --- | --- |
| `stale-kb-id` | high | 配置里的 kbId 已失效（220004）。会按名称自动解析成新 ID 继续巡检，并提示更新 topics.json |
| `duplicate-title` | high（同文件夹）/ medium（跨文件夹） | 去掉扩展名、`(1)`、`副本`、`_260911000046_1.` 系统去重后缀后标题完全相同 |
| `duplicate-variant` | low | 主干相同但格式/后缀不同（`报告.pdf` vs `报告.docx`） |
| `weak-title` | medium | `未命名`、`新建 Word 文档`、`微信图片_…`、`tencent_…`、纯日期、纯数字、哈希串、裸 URL；中文不足 2 字或纯英文不足 4 字符 |
| `empty-description` | medium | 知识库简介为空 |
| `no-recommended-questions` | low | 没有推荐问题 |
| `empty-folder` | low | 递归时实际为空的文件夹 |
| `root-clutter` | low | 根目录直接堆了 ≥30 个条目且没有在用的子文件夹 |

只扫根目录时看不到子文件夹内部的重复；要全量查重加 `--recurse`。

## summary.cjs — 知识号运营摘要（只读）

```bash
node scripts/summary.cjs                    # 近 7 天；含知识库条目数/成员数（需凭证）
node scripts/summary.cjs --no-kb            # 纯离线，只读 topics.json + publisher-state.json
node scripts/summary.cjs --days 14 --stale-days 3
node scripts/summary.cjs --today 2026-11-30 # 补算历史周报
node scripts/summary.cjs --save reports/weekly
```

输出：总览表（状态 / 选题池 / 本轮进度 / 累计 / 窗口内 / 最近发文 / 间隔）→ 每库小节（下一篇选题、条目数、板块分布、最近 3 篇、异常）→ **建议动作**（可直接复制的 `publish.cjs --kb <id>` 命令）。

异常：`stale-kb-id`（high，最先出现）、`stale` 停更、`never-published`、`orphan-state`（状态里有但 topics.json 里没有）、`pool-recycled`（选题池轮转 ≥2 轮）、`multi-per-day`、`missing-article-file`。

日期按 UTC 计算，与 `publish.cjs` 写 `last_date` 的口径一致。

## note-to-kb.cjs — 笔记挂库（写入）

```bash
# 新建笔记并挂到知识库（正文需有 `# 标题`，或加 --title）
node scripts/note-to-kb.cjs --file draft.md --kb-name "AI漫剧知识库集中营"
node scripts/note-to-kb.cjs --content "# 标题
正文" --kb ima_kb_xxxxxxxx

# 把已有笔记挂到知识库
node scripts/note-to-kb.cjs --note-id <noteId> --kb ima_kb_xxxxxxxx [--folder folder_xxx]

# 只建笔记 / 只校验
node scripts/note-to-kb.cjs --file draft.md --title "自定义标题" --no-attach
node scripts/note-to-kb.cjs --file draft.md --kb-name "xx" --dry-run
```

两步写入：`openapi/note/v1/import_doc` → `openapi/wiki/v1/add_knowledge`（`media_type=11`）。

- **先校验再写入**：目标知识库先经服务端校验；`--kb` 传了旧格式 ID 会直接报 220004 并给出 `--kb-name` 建议，不会出现"笔记建好了却挂不上库"。
- 若建笔记成功、挂库失败，错误信息会带上 `note_id` 和可直接重试的命令，用 `--note-id` 重试即可，**不要重新建笔记**。
- `import_doc` 没有 `title` 字段，标题取自正文 H1；正文缺 H1 时自动前置 `# <title>`，正文已有 H1 则以正文为准。
- 文件来源做严格 UTF-8 校验（非法字节直接拒绝），对齐 nbder-ima-skill 的强制要求。

面向用户汇报时只说「已挂到知识库「XX」」，不要展示 `note_id` / `media_id` / `knowledge_base_id`。

## 盘点与补强（先审计再写入）

对知识库做**盘点 → 找缺口 → 补来源 → 回读验证 → 出报告**。核心原则：**不能靠推断，全靠读写验证。** 动手前先读 [`references/enrich.md`](references/enrich.md)（通道对照、验证阶梯、已知会失败的来源、找官方原文的检索技巧、引用纪律、报告结构）。

```bash
# ① 盘点（只读）：结构体检，再按文件夹逐条看标题判断是否贴题
node scripts/audit.cjs --kb-name "知识库名" --recurse

# ② 补源（写入）：urls.txt 每行 "URL | 特征句"，先 dry-run
node scripts/import-urls.cjs --kb-name "知识库名" --folder "文件夹名" --file urls.txt --dry-run
node scripts/import-urls.cjs --kb-name "知识库名" --folder "文件夹名" --file urls.txt --wait 600 --save reports/enrich

# ③ 复查（只读，可反复执行，直到全部「已索引」）
node scripts/import-urls.cjs --reverify reports/enrich.json --wait 600
```

1. **定位**：按名称精确匹配目标库；不要用分享链接里猜的 ID。
2. **盘点先读不写**：条目数说明不了贴不贴题，要逐条读 `title`。跑题或名实不符的目录只记录并给移出建议，**不代用户删除**（OpenAPI 没有删除接口）。
3. **补源**：写入前自己先确认来源是原文；不要靠编号规律猜 URL。IMA 抓不到的源，把本机读到的正文整理成 Markdown 走 `note-to-kb.cjs`。
4. **验证**：`ret_code=0` 只是被受理。只有「已索引」（条目仍在列表里，且 `search_knowledge` 按特征句能找回）才能报告入库成功；`import-urls.cjs` 退出码 2 表示还不能报告成功。
5. **失败的源换源，不要重试**（清单见 reference）。
6. **报告**：写入清单（来源 / 状态）、目录名实相符度、待处理清单（只列不删）、内容风险、接口能力实测表、仍缺的方向。

## 输出与退出码

- stdout 只有报告（Markdown；`--json` 时为 JSON；`note-to-kb.cjs` / `import-urls.cjs` 恒为 JSON），进度/警告全在 stderr，可直接重定向落盘。
- `--save <path>` 同时写 `<path>.json` 与 `<path>.md`。
- 退出码：0 正常；1 运行错误；2 `audit.cjs --fail-on` 达阈值，或 `import-urls.cjs` 有条目未能确认入库。
- 错误统一是 stderr 上一行 `{"code":-100|220004|...,"msg":"..."}`，`msg` 可直接展示给用户。

## 注意事项（2026-12 实测；nbder-ima-skill 已把同样内容写进 `knowledge-base/references/api.md` 的「实测补充」，上游官方文档可能仍滞后）

- **知识库 ID 现为 `ima_kb_XXXXXXXX`**。旧 base64 式 ID 返回 `code=220004`。publisher 的 `topics.json` 若还是旧 ID，`openapi` 模式会失败——这是"发不出去"的第一嫌疑。
- `search_knowledge_base` 返回的是 `kb_id` / `kb_name`（不是文档的 `id` / `name`），并带 `content_count` / `member_count` / `description`。
- `get_knowledge_list` 里**文件夹没有 `folder_id` 键**：`media_type=99` 即文件夹，`media_id` 形如 `folder_xxx`，用它作为 `folder_id` 再深入。根目录条目的 `parent_folder_id` 等于知识库 ID，不是空。
- 列表接口会把长标题截断成约 40 字的 `..`，查重按截断后的标题比对，结果需人工确认。
- `import_urls` 必须同时带 `knowledge_base_id` 与 `folder_id`（根目录传知识库 ID），`urls` 是扁平数组、每次最多 10 个。
- **列表条目没有解析状态字段**。`get_media_info` 对网页返回 `ima.qq.com/wiki/?shareId=…` 分享页（页面外壳，不是正文），对文件返回带签名请求头的 COS 快照，对公众号文章返回原链接。确认网页正文是否入库要靠 `search_knowledge`，详见 `references/enrich.md`。
- 巡检、摘要与复查**不修改任何内容**；写入脚本只有 `note-to-kb.cjs` 和 `import-urls.cjs`。条目无法通过接口删除，同一 URL 重复导入是否去重也未实测——导入前先核对清单。
- 账号下知识库很多时 `--all` 要配 `--max-kb`；脚本内置频控退避（110021）与每库间隔 `--delay-ms`。
- 不要用 `process.exit()`：Windows 下管道句柄未关闭时会触发 libuv 断言崩溃（退出码 `0xC0000409`），用 `process.exitCode`。
