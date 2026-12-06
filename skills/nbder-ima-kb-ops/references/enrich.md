# 知识库盘点与补强（先审计再写入）

对目标知识库做**真实盘点 → 识别缺口 → 补一手来源 → 回读验证 → 产出报告**。核心原则：**不能靠推断，全靠读写验证。**

本规程并入自 `ima-kb-audit-and-enrich`（在 WorkBuddy 里走 ima-mcp 连接器沉淀下来的做法）。本技能用本机脚本调用同一套 IMA OpenAPI，下面把连接器时代的字段与做法逐条换算；两种通道的对应关系留在第 0 节。

## 0. 通道与写操作入口

| 步骤 | 本技能（本机脚本，底层是 nbder-ima-skill 的 `ima_api.cjs`） | ima-mcp 连接器（所在环境提供时） |
| --- | --- | --- |
| 列知识库、按名称定位 | `search_knowledge_base`（条目是 `kb_id` / `kb_name`） | `get_knowledge_base_list` |
| 列条目、进文件夹 | `get_knowledge_list`（传 `folder_id`） | `get_knowledge_list` |
| 导入网页 / 公众号文章 | `scripts/import-urls.cjs` → `import_urls` | `import_urls` |
| 确认内容已入库 | `search_knowledge` + `get_media_info` | `fetch_media_content` |

- 本机通道需要 Node.js 与凭证（环境变量 / `~/.config/ima/config` 多 profile / 旧式文件均可）。
- **表述纪律**：说"**本次连接的接口未提供**"，不要说"IMA 从设计上不支持"。本机工具清单不等于客户端能力。

## 1. 定位目标库

用名称精确匹配（`--kb-name "知识库名"` → `search_knowledge_base` → `kb_id`）。
不要相信从分享链接里猜出来的 ID；也不要把公开搜索命中的 ima 页面当成目标库内容。

写入前看 `role_type`：当前账号是「普通成员」时没有写权限，`import-urls.cjs` 会在写入前直接拒绝。

## 2. 盘点（先读，不写）

1. 结构体检：`node scripts/audit.cjs --kb-name "知识库名" --recurse`（重复条目、弱标题、空文件夹、根目录堆积、失效 ID）。
2. 逐文件夹列举：`get_knowledge_list` 不传 `folder_id` 列根目录，其中 `media_type=99` 的条目就是文件夹，它的 `media_id`（形如 `folder_xxx`）即 `folder_id`，再逐个深入。

要点：

- 全库条目数以 `search_knowledge_base` 返回的 `content_count` 为准（含文件夹）。`current_path[].file_number` / `folder_number` 实测恒为 `"0"`，不能用来计数。
- 文件夹自己也占 1 条计数；要算清必须逐文件夹列举。**每个文件夹有多少条，说明不了贴不贴题。**
- 判断"是否跑题"必须**逐条读 `title`**（列表接口会把长标题截断为约 40 字），数条目数没用。

发现跑题 / 名实不符的目录时，如实记录并给出移出建议——**不代用户删除**。OpenAPI 没有删除接口，移动接口（`move_knowledge`）尚未实测。

## 3. 补源（写入）

按来源能否被 IMA 抓取选择路径：

| 情况 | 做法 |
| --- | --- |
| 网页 / 公众号文章，IMA 能抓 | `import-urls.cjs`（`import_urls`） |
| 源站 IMA 抓不到（见第 5 节），但本机能读到正文 | 把正文整理成 Markdown，用 `note-to-kb.cjs --file` 挂库；比让用户去客户端粘贴省事，而且能验证 |
| 本地文件（PDF / Word 等） | nbder-ima-skill 的文件上传流程（`preflight-check.cjs` → `create_media` → COS 上传 → `add_knowledge`） |

写入前先自己打开或抓取来源，确认是原文且内容完整；**不要靠编号规律猜 URL**——猜错会往用户库里塞 `404 Not Found` 之类的垃圾条目，而条目无法通过接口删除。

`import_urls` 的格式要求（踩过的坑）：

- **`knowledge_base_id` 必填**，只给 `folder_id` + `urls` 会报 `must have required property`。
- **`folder_id` 也必填**，导入根目录时传知识库 ID 本身。
- `urls` 必须是**扁平字符串数组**；写成嵌套数组报 `must be array`。一次最多 10 个 URL。
- 同一 URL 重复导入是否去重**未实测**。导入前先核对清单，不要盲目重跑。

```bash
# urls.txt 每行一条：URL，或 "URL | 特征句"
# 特征句 = 来源正文里一句有辨识度的原话（建议 6–30 字）；不要取标题里的词
node scripts/import-urls.cjs --kb-name "知识库名" --folder "文件夹名" --file urls.txt --dry-run          # 先看计划，不写入
node scripts/import-urls.cjs --kb-name "知识库名" --folder "文件夹名" --file urls.txt --wait 600 --save reports/enrich
node scripts/import-urls.cjs --reverify reports/enrich.json --wait 600                                  # 稍后复查尚未确认的条目
```

- 脚本先校验知识库（旧格式 ID 会得到 220004 与改用 `--kb-name` 的提示）、角色与目标文件夹，再按每批 10 个写入。某一批整体失败（频控重试用尽、无权限、网络错误）即停止，后面的条目保持「未导入」，修正后只重传这些链接。
- `--folder` 写名称时只匹配**根目录下**的文件夹；更深的文件夹先用第 2 节的方法列出，再传 `folder_id`。
- 退出码：0 全部「已索引」；2 有条目未能确认入库；1 运行错误。**退出码 2 不等于写失败，但不能据此报告入库成功。**

## 4. 验证（最关键，别省）

**`ret_code=0`（甚至拿到了 `media_id`）只代表请求被受理，不代表内容有效。**

本技能的验证阶梯（`import-urls.cjs` 自动执行；2026-12-07 用真实账号只读实测）：

| 级别 | 做法 | 能说明什么 |
| --- | --- | --- |
| 1 已受理 | `import_urls` 对该 URL 返回 `ret_code=0` 与 `media_id` | 请求被接受 |
| 2 在库 | `get_knowledge_list`（目标文件夹）里能找到该 `media_id` | 条目还在，没有被回收 |
| 3 已索引 | `search_knowledge`（`query` = 特征句，`knowledge_base_id` = 目标库）的结果里有该 `media_id` | IMA 已解析并索引了正文 |
| 4 读回 | `get_media_info` 取 `url_info.url` | 见下表，视条目类型而定 |

- **落地标准：只有「已索引」才能报告"入库成功"。** 没有提供特征句的条目最多只能到「已入库，未确认索引」。
- OpenAPI 的列表条目只有 `{ media_id, title, parent_folder_id, tags, media_type }`，**没有解析状态或进度字段**。解析需要时间，刚导入后检索不到属正常：用 `--wait 600` 等待，或稍后 `--reverify`。10 分钟仍检索不到按失败处理，**换源，继续等没有意义**。
- `search_knowledge` 返回的 `highlight_content` 实测为空，不要依赖它；命中名次也不稳定，只看结果里有没有这个 `media_id`。特征句取自正文，可以避免"标题匹配上了、正文还没解析"的误判。
- 条目可能被 IMA 静默回收：`media_id` 返回过 ≠ 还在。复查时列表里已经没有，就是已消失，换来源重新导入。

`get_media_info` 返回的访问链接（实测）：

| 条目类型 | `url_info.url` | 怎么读回 |
| --- | --- | --- |
| 文件（PDF 等） | `*.ima.myqcloud.com` 上带签名的快照 | 必须带上 `url_info.headers` 里的请求头去 GET，得到的是存储的原始字节，可比对大小与内容 |
| 公众号文章（`media_type=6`） | 原链接 `mp.weixin.qq.com/...` | 抓原链接 |
| 网页（`media_type=2`） | `https://ima.qq.com/wiki/?shareId=…` 分享页 | **是页面外壳（实测一例约 13KB 的 HTML），不是正文**；确认正文请用第 3 级的检索 |
| 笔记（`media_type=11`） | `chrome://note/?docid=…` | 仅 ima 客户端可打开 |

ima-mcp 连接器的判定规则（只有连接器返回 `media_state` / `parse_progress` / `file_size` 时才适用，本技能的脚本拿不到这些字段）：

| 指标 | 含义 |
| --- | --- |
| `media_state: 2` | 解析成功 |
| `media_state: 3` | **解析失败**（配合 `file_size: 0` 即可判定，不必等） |
| `parse_progress` ≤1% 且 **10 分钟无变化** | 判定该源抓取失败，**立即换源，继续等没意义** |
| `parse_progress` 停在低位数后被 IMA 静默回收 | 条目会消失；`media_id` 返回过 ≠ 还在 |
| `file_size` 小 | **不能据此判断内容不全**——5.7KB 也可能含整编《民法典》条文，必须读正文 |

## 5. 已知会失败的源（换源，别重试）

| 域名 / 类型 | 表现 | 替代方案 |
| --- | --- | --- |
| `anthropic.com` | 卡 1%–2%，后被回收（多次尝试全败） | archive.org 也无效；改用本机抓到正文后走 `note-to-kb.cjs`，或让用户在客户端手动粘贴 / 上传文件 |
| `gdprhub.eu` | Anubis 反爬，返回机器人验证页但仍 `ret_code=0` | 换 `oldid=` 的其他版本，或换源（如本国监管机构站） |
| 部分人民网链接 | 卡 1% 直到失败 | 换其他央媒 / 政府网转载版 |
| SPA 站点（如 `character.ai/tos`） | `file_size=0`、`media_state=3` | 找含**逐字条款**的第三方镜像（ConductAtlas、TOS Tracker）或存档快照 |
| `politics.people.com.cn` / `cpc.people.com.cn` | 部分页面 404 或抓不全 | 改 `cet.com.cn`、`gov.cn`、`xinhuanet.com` |

**不要靠编号规律猜 URL**——不确定就先用联网检索确认。

## 6. 找官方原文的检索技巧（很有效）

直接搜政府官网**经常搜不到深链**（搜索引擎对 `c_1776xxxx` 这类编号页收录极弱）。改成：

1. **搜"律所 / 机构月报 / 研究报告 + 参考资料"**——这类汇编会把官网深链**原样列出**。
2. 搜"<文件名> 是否已正式发布 / 施行"——二手解读文里常带原文链接。
3. 政府公报 `gov.cn/gongbao/` 比部门站更好抓。
4. 人民网注意 **`/BIG5/` 前缀＝繁体转码**，去掉即简体；两个都导入会产生繁简重复条目。

## 7. 引用纪律（写报告时必须标注）

区分层次，不要让用户误引：

- **规范性文件**：法律 / 部门规章 / 司法解释 → 可引用，但须注明现行有效状态。
- **征求意见稿**：**必须标注"征求意见稿 + 公布日 + 意见截止日"**，不得当作现行有效。判断是否已成正式稿的诀窍：看**施行条款日期是否留空**。
- **自愿行为准则**（如欧盟 Code of Practice）：签署 ≠ 免责；未签署者可用其他方式自证合规。
- **行业博客 / 技术博客**：可给工程做法，**不是标准**，不得当作权威依据。
- **企业单方声明**（如厂商保留承诺）：≠ 法定权利，须写明承诺边界与例外。

## 8. 产出

报告的结构建议：

1. 本次写入清单（每条含**来源 / 状态 / 关键内容**；`import-urls.cjs --save` 生成的 `.md` 可直接作为这一节）
2. 目录结构与名实相符度
3. 大文件夹的分类清单（建议移出 / 归位 / 保留）
4. **待处理清单**（重复、空壳、自己造成的失败条目）——只列不删
5. 内容风险（有 AI 生成痕迹、无来源的确定性断言）
6. 接口能力实测表
7. 建议执行顺序（按"30 秒能做完的"排在前面）
8. 仍缺的方向 + 已解决项的划记

删除没有接口，只能在 ima 客户端手动做；移动、重命名、修改简介与推荐问题有接口但尚未实测（见 nbder-ima-skill 的 `knowledge-base/references/manage.md`），需要用户确认后再试。这些统一写进"需用户手动处理"，按耗时排序。

面向用户汇报时只说链接与状态（「已导入并确认」「导入被拒」），不要展示 `media_id` / `knowledge_base_id` / `folder_id`。

把**失败模式与换源决策**记进所用智能体的记忆或工作日志——这些比成果更容易复用。
