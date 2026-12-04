# Knowledge Base (知识库)

API base path: `openapi/wiki/v1` — 完整数据结构和接口参数详见 `references/api.md`；标签、知识库与文件管理、权限三组扩展接口分别见 `references/tag.md`、`references/manage.md`、`references/permission.md`。

## 接口决策表

| 用户意图                                      | 调用接口                                                               | 关键参数                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 上传文件到知识库                              | `check_repeated_names` → `create_media` → COS Upload → `add_knowledge` | `media_type`（按扩展名），`knowledge_base_id`，`file_name`，`file_size`                            |
| 上传文件到知识库的某个文件夹                  | 先定位文件夹 → 同上（`folder_id` 传入目标文件夹 ID）                   | 见「文件夹操作」章节                                                                               |
| 添加网页/微信文章到知识库                     | `import_urls`                                                          | `urls`（1-10 个），`knowledge_base_id`，`folder_id`（根目录传 `knowledge_base_id`）               |
| 添加笔记到知识库                              | `add_knowledge`                                                        | `media_type=11`，`note_info.content_id=<note_id>`，`knowledge_base_id`                             |
| 添加 URL（文件型）到知识库                    | `check_repeated_names` → 下载文件 → 走"上传文件"流程                   | URL 指向 PDF/Word/PPT 等文件时，按文件方式处理                                                     |
| 检查文件名是否重复                            | `check_repeated_names`                                                 | `params[].name`，`params[].media_type`，`knowledge_base_id`，`folder_id`                           |
| 获取知识库信息                                | `get_knowledge_base`                                                   | `ids`（1-20 个，不重复）                                                                           |
| 浏览知识库内容列表 / 浏览文件夹               | `get_knowledge_list`                                                   | `knowledge_base_id`，`cursor`，`limit`(1~50)，可选 `folder_id`、`knowledge_base_name`、`folder_name` |
| 按标签筛选知识库内容                          | `get_knowledge_list`                                                   | `tags`（多个标签任一满足；范围是整个知识库），`knowledge_base_id`，`cursor`，`limit`(1~50) |
| 在知识库中搜索（含文件和文件夹）              | `search_knowledge`                                                     | `query`，`knowledge_base_id`，可选 `knowledge_base_name`                                             |
| 按关键词查找知识库（用户知道名字但不知道 ID） | `search_knowledge_base`                                                | `query`，`cursor`，`limit`(1~20)                                                                   |
| 已有知识库 ID，要确认名称或自己在库中的角色   | `search_knowledge_base`                                                | `query: ""`，`knowledge_base_id`，`cursor`，`limit`(1~20)                                          |
| 发现公开广场上的知识库                        | `search_knowledge_base_in_square`                                      | `question`，`cursor`，`limit`(1~20)                                                                |
| 给文件打标签、移除标签、查看/重命名/删除标签  | `tag.md` 中的 5 个接口                                                  | 读取 `references/tag.md`；写操作前确认角色                                                         |
| 创建知识库、修改知识库信息、创建文件夹、重命名、置顶、移动文件 | `manage.md` 中的 6 个接口                      | 读取 `references/manage.md`；写操作前确认角色                                                      |
| 修改知识库权限、加入知识库、修改文件访问状态  | `permission.md` 中的 3 个接口                                           | 读取 `references/permission.md`；权限修改前必须让用户确认                                          |
| 查看/了解自己有哪些知识库                     | `search_knowledge_base`（`query` 传空字符串）                          | `query: ""`，`cursor`，`limit`(1~20)                                                               |
| 统计自己共有多少知识库                       | `scripts/count-knowledge-bases.cjs`                                   | 自动遍历全部游标分页；可选 `--profile <name>`                                                       |
| 添加内容但**未指定**目标知识库                | `get_addable_knowledge_base_list` → 展示列表让用户选择                 | `cursor`，`limit`(1~50)                                                                            |
| 查看原文、分析原文、导出原文                  | `get_media_info`                                                       | `media_id`；导出/下载时在 URL 后追加 `response-content-type` + `response-content-disposition` 参数 |

### `search_knowledge_base` vs `get_addable_knowledge_base_list`

| 场景                                             | 使用接口                                       | 原因                               |
| ------------------------------------------------ | ---------------------------------------------- | ---------------------------------- |
| 用户说了知识库名称（如"添加到产品文档库"）       | `search_knowledge_base`                        | 按名称搜索，找到 ID 后继续操作     |
| 用户想浏览/了解某个知识库                        | `search_knowledge_base` → `get_knowledge_base` | 先搜到 ID，再获取详情              |
| 用户想查看自己有哪些知识库（无具体关键词）       | `search_knowledge_base`（`query: ""`）         | 空 query 返回用户的所有知识库列表  |
| 用户要添加内容但**没说添加到哪个知识库**         | `get_addable_knowledge_base_list`              | 列出有权限添加的知识库，让用户选择 |
| 用户说"添加到知识库"但上下文中无法确定哪个知识库 | `get_addable_knowledge_base_list`              | 同上，不要猜测，让用户选择         |

**绝不要**在用户已明确指定知识库名称时调用 `get_addable_knowledge_base_list`。

---

## 写入类工作流

### ⛔ 文件上传安全门（仅适用于文件上传 → `add_knowledge`）

文件上传必须按以下顺序执行；读取、搜索和浏览操作不受此门影响：

1. **原始文件预检：** 先运行 `scripts/preflight-check.cjs`。`pass=false` 立即拒绝，不询问是否继续；不支持的视频、`file://` URL、超限文件或类型/签名不匹配的图片不得进入后续步骤。
2. **文件名与重名检查：** `title` 必须原样等于 `file_name`（含扩展名），不得改名；调用 `check_repeated_names` 后，重名时只允许用户选择保留副本（追加时间戳）或取消，不支持覆盖。
3. **媒体创建与上传：** `create_media` 成功后使用返回的临时 COS 凭证上传原始文件；上传命令非零退出立即停止，不得调用 `add_knowledge`。
4. **完成写入：** 仅在 COS 上传成功后调用 `add_knowledge`，并再次检查业务响应 `code=0`；任一步失败向用户报告 `msg` 并停止。

`preflight-check.cjs` 只负责上传前原始文件校验，不转码、不压缩、不重编码；`cos-upload.cjs` 只负责二进制上传，不能替代预检。

### ⛔ 管理类写操作安全门（标签 / 文件夹 / 移动 / 权限）

适用于 `tag.md`、`manage.md`、`permission.md` 中的全部写接口。这些接口多数无法撤回，执行前依次满足：

1. **确认目标与角色。** 用 `search_knowledge_base` 传 `knowledge_base_id` 取回该库，核对 `kb_name` 与用户所说一致，并查看 `role_type`。是「普通成员」时不要调用写接口，直接告知用户没有权限。
2. **带上名称做二次校验。** 知道名称时必须传接口对应的知识库、文件夹或文件名称参数（`kb_name`、`knowledge_base_name`、`folder_name`、`item_name`、`current_name` 等，见各接口文档）。返回 `220001`（名称不匹配）时停下来重新定位，不要省略参数重试。
3. **确认用户意图。** 创建知识库、创建文件夹、移动、修改权限、重命名标签、删除标签，只有在用户明确要求时才执行；用户没有明说时先说明要做什么，得到同意后再调用。
4. **说明影响范围。** `tag_delete` 会解除整个知识库中该标签与所有文件的关联；`tag_rename` 在新名称已存在时会把两组标签合并；跨知识库移动和权限修改会影响其他成员。调用前先查出受影响的文件数量或对象（`tag_list`、`get_knowledge_list` 传 `tags`），告诉用户并得到确认。
5. **没有删除接口。** 知识库、文件夹、文件都无法通过 API 删除，移动和重命名也没有撤销接口。用户要求删除时，告知需要在 ima 客户端中手动操作，不要寻找或构造删除接口。
6. **ID 原样使用。** `id`、`knowledge_base_id`、`media_id`、`folder_id` 必须原样传入其他接口返回的值，不要去掉前缀、截取或改写。

`manage.md` 与 `permission.md` 中的接口尚未实测，首次使用时先向用户说明这一点。

### 上传文件到知识库

完整流程：原始文件预检 → 重名检查 → 创建媒体 → COS 上传成功门 → 添加知识。

```bash
# ── Step 1: preflight-check.cjs（原始文件预检） ──
# 有扩展名时自动推断；无扩展名时需传 --content-type
if ! PREFLIGHT=$(node "$SKILL_DIR/knowledge-base/scripts/preflight-check.cjs" \
  --file "/path/to/report.pdf"); then
  echo "$PREFLIGHT" >&2
  exit 1
fi
echo "$PREFLIGHT"
# pass=false → 终止，将 reason 展示给用户。NEVER ask "want to try?"

# ── Step 2: Extract fields ──
FILE_NAME=$(echo "$PREFLIGHT" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(d.file_name)")
FILE_EXT=$(echo "$PREFLIGHT" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(d.file_ext)")
FILE_SIZE=$(echo "$PREFLIGHT" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(d.file_size))")
MEDIA_TYPE=$(echo "$PREFLIGHT" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(String(d.media_type))")
CONTENT_TYPE=$(echo "$PREFLIGHT" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));process.stdout.write(d.content_type)")

# ── Step 3: check_repeated_names（重名检查） ──
# MANDATORY for ALL file uploads (media_type 1/3/4/5/7/9/13/14/15/20/21).
# is_repeated=true → ask user: keep both (append _YYYYMMDDHHmmss) or cancel.
CHECK_BODY=$(jq -n --arg name "$FILE_NAME" --argjson media_type "$MEDIA_TYPE" --arg kb_id "<kb_id>" \
  '{params: [{name: $name, media_type: $media_type}], knowledge_base_id: $kb_id}')
ima_api "openapi/wiki/v1/check_repeated_names" "$CHECK_BODY"
# folder_id is optional — omit for root, include for subfolder

# ── Step 4: create_media ──
CREATE_BODY=$(jq -n --arg file_name "$FILE_NAME" --argjson file_size "$FILE_SIZE" \
  --arg content_type "$CONTENT_TYPE" --arg kb_id "<kb_id>" --arg file_ext "$FILE_EXT" \
  '{file_name: $file_name, file_size: $file_size, content_type: $content_type,
    knowledge_base_id: $kb_id, file_ext: $file_ext}')
CREATE_MEDIA_RESP=$(ima_api "openapi/wiki/v1/create_media" "$CREATE_BODY")
# Extract media_id and cos_credential fields. code≠0 → terminate.
# Keep the returned cos_key and credentials only for this upload workflow.

# ── Step 5: cos-upload.cjs（非零退出即停止） ──
# ⚠️ Large files may exceed default 120s timeout — set --timeout explicitly.
node "$SKILL_DIR/knowledge-base/scripts/cos-upload.cjs" \
  --file "/path/to/report.pdf" \
  --secret-id "<cos_credential.secret_id>" \
  --secret-key "<cos_credential.secret_key>" \
  --token "<cos_credential.token>" \
  --bucket "<cos_credential.bucket_name>" \
  --region "<cos_credential.region>" \
  --cos-key "<cos_credential.cos_key>" \
  --content-type "$CONTENT_TYPE" \
  --start-time "<cos_credential.start_time>" \
  --expired-time "<cos_credential.expired_time>" \
  --timeout 300000
# ⛔ 非零退出 → 立即停止，不得调用 add_knowledge。

# ── Step 6: add_knowledge（title = file_name） ──
# ONLY execute if Step 5 succeeded (exit code 0).
# add_knowledge will verify the file was uploaded — no separate verify step needed.
ADD_BODY=$(jq -n --argjson media_type "$MEDIA_TYPE" --arg media_id "<media_id>" \
  --arg title "$FILE_NAME" --arg kb_id "<kb_id>" --arg cos_key "<cos_credential.cos_key>" \
  --argjson file_size "$FILE_SIZE" \
  '{media_type: $media_type, media_id: $media_id, title: $title,
    knowledge_base_id: $kb_id,
    file_info: {cos_key: $cos_key, file_size: $file_size, file_name: $title}}')
ima_api "openapi/wiki/v1/add_knowledge" "$ADD_BODY"
```

#### 批量上传时的重复处理

可一次性检查所有文件名（最多 2000 个）：

```bash
# 批量重名检查
ima_api "openapi/wiki/v1/check_repeated_names" '{
  "params": [
    {"name": "report.pdf", "media_type": 1},
    {"name": "slides.pptx", "media_type": 4},
    {"name": "data.xlsx", "media_type": 5}
  ],
  "knowledge_base_id": "<kb_id>",
  "folder_id": "<folder_id>"
}'
# 根目录时省略 folder_id。
# is_repeated=true → "以下文件已存在同名：report.pdf。是否保留两者？（不支持替换）"
# 保留两者 → append _YYYYMMDDHHmmss；取消 → remove from upload list
```

### 添加网页/微信文章到知识库

```bash
# 非文件上传不执行文件重名、媒体创建和 COS 上传步骤
# import_urls 的 folder_id 必填；根目录传 knowledge_base_id
ima_api "openapi/wiki/v1/import_urls" '{
  "knowledge_base_id": "<kb_id>",
  "folder_id": "<kb_id>",
  "urls": [
    "https://example.com/article",
    "https://mp.weixin.qq.com/s/xxxxx"
  ]
}'

# 添加到指定文件夹
ima_api "openapi/wiki/v1/import_urls" '{
  "knowledge_base_id": "<kb_id>",
  "folder_id": "<folder_id>",
  "urls": ["https://example.com/article"]
}'
# 返回 results 映射：{ "<url>": { url, ret_code, media_id } }
```

### 添加笔记到知识库

```bash
ima_api "openapi/wiki/v1/add_knowledge" '{
  "media_type": 11,
  "note_info": { "content_id": "<note_id>" },
  "title": "笔记标题",
  "knowledge_base_id": "<kb_id>"
}'
```

### 添加 URL 到知识库（自动检测文件型 URL）

URL 可能指向网页或可下载文件。检测逻辑 → see `references/api.md §URL Type Detection`。

**文件型 URL 处理流程**：

```bash
# 1. 探测 URL 类型
CONTENT_TYPE=$(curl -sI -L "<url>" | grep -i "^content-type:" | tail -1 | awk '{print $2}' | tr -d '\r')

# 2. 下载到临时目录
TEMP_DIR=$(mktemp -d)
curl -sL -o "$TEMP_DIR/paper.pdf" "<url>"

# 3. preflight-check.cjs（原始文件预检）
if ! PREFLIGHT=$(node "$SKILL_DIR/knowledge-base/scripts/preflight-check.cjs" \
  --file "$TEMP_DIR/paper.pdf" --content-type "$CONTENT_TYPE"); then
  echo "$PREFLIGHT" >&2
  exit 1
fi
# pass=false → terminate

# 4. Follow "上传文件到知识库" workflow from the重名检查 step

# 5. Clean up
rm -rf "$TEMP_DIR"
```

**文件名推断**（优先级）：Content-Disposition header → URL path → last URL segment + Content-Type extension

---

---

## 文件夹操作

知识库内容以文件夹层级组织。文件夹 ID 以接口返回的 `media_id` 为准，不要凭空构造前缀。

实测（2026-12，详见 `references/api.md` 的「实测补充」）：列表里 **`media_type=99` 的条目就是文件夹**（没有 `folder_id` 键），其 `media_id` 形如 `folder_xxx`；根目录条目的 `parent_folder_id` 等于 `knowledge_base_id`。

**核心规则**：

- `add_knowledge`、`check_repeated_names`、`get_knowledge_list` 的 `folder_id` 可选；操作根目录时省略。
- `import_urls` 的 `folder_id` 必填；操作根目录时传 `knowledge_base_id`，指定子文件夹时传该文件夹 ID。
- `get_knowledge_list` 返回的 `current_path`（`FolderInfo[]`）= 面包屑。

### 定位文件夹（用户只给了名称）

```bash
# 方法 1：搜索（推荐）
ima_api "openapi/wiki/v1/search_knowledge" '{
  "query": "文件夹名称",
  "knowledge_base_id": "<kb_id>",
  "cursor": ""
}'
# 从 info_list 找匹配文件夹，取 media_id 作为 folder_id

# 方法 2：逐级浏览
ima_api "openapi/wiki/v1/get_knowledge_list" '{
  "knowledge_base_id": "<kb_id>",
  "cursor": "",
  "limit": 50
}'
```

---

## 查询类工作流（无安全门限制）

### 获取知识库信息

```bash
ima_api "openapi/wiki/v1/get_knowledge_base" '{"ids": ["<kb_id>"]}'
```

### 浏览知识库内容

```bash
# 根目录
ima_api "openapi/wiki/v1/get_knowledge_list" '{"knowledge_base_id": "<kb_id>", "cursor": "", "limit": 20}'

# 指定文件夹（可用名称做二次校验：名称与 ID 不匹配时返回 220001，不会返回数据）
ima_api "openapi/wiki/v1/get_knowledge_list" '{"knowledge_base_id": "<kb_id>", "folder_id": "<folder_id>", "folder_name": "会议纪要", "cursor": "", "limit": 20}'

# 按标签筛选（整个知识库范围内带「需求」标签的条目；多个标签任一满足）
ima_api "openapi/wiki/v1/get_knowledge_list" '{"knowledge_base_id": "<kb_id>", "tags": ["需求"], "cursor": "", "limit": 50}'
# 翻页：用 next_cursor，is_end=true 时停止
```

### 搜索知识库内容 / 搜索知识库列表

```bash
ima_api "openapi/wiki/v1/search_knowledge" '{"query": "关键词", "knowledge_base_id": "<kb_id>"}'

# 搜索知识库列表（按名称）
ima_api "openapi/wiki/v1/search_knowledge_base" '{"query": "关键词", "cursor": "", "limit": 20}'

# 查看所有知识库
ima_api "openapi/wiki/v1/search_knowledge_base" '{"query": "", "cursor": "", "limit": 20}'

# 已有知识库 ID：确认名称与自己的角色（role_type）
ima_api "openapi/wiki/v1/search_knowledge_base" '{"query": "", "knowledge_base_id": "<kb_id>", "cursor": "", "limit": 20}'

# 发现公开广场上的知识库（next_cursor 为空表示没有更多）
ima_api "openapi/wiki/v1/search_knowledge_base_in_square" '{"question": "关键词", "cursor": "", "limit": 20}'
```

### 统计知识库总数

用户询问“我有多少知识库”或需要准确总数时，**必须使用统计脚本自动遍历全部分页**，不要只统计第一页，也不要临时创建分页脚本：

```bash
# 使用 default 凭证
node knowledge-base/scripts/count-knowledge-bases.cjs

# 使用 ~/.config/ima/config 中的指定 profile
node knowledge-base/scripts/count-knowledge-bases.cjs --profile <profile_name>
```

成功响应：`{"code":0,"msg":"success","data":{"count":510,"pages":26}}`。面向用户只展示 `count`，不要展示内部 ID 或无关的分页细节。

### 获取可添加的知识库列表

**仅当用户未指定目标知识库时使用**。

```bash
ima_api "openapi/wiki/v1/get_addable_knowledge_base_list" '{"cursor": "", "limit": 20}'
```

### 获取媒体原文内容

```bash
RESPONSE=$(ima_api "openapi/wiki/v1/get_media_info" '{"media_id": "<media_id>"}')
```

**处理分支**：

| 条件                                                    | 处理                                                              |
| ------------------------------------------------------- | ----------------------------------------------------------------- |
| `media_type=11` 且 `notebook_ext_info.notebook_id` 存在 | 将 `notebook_id` 作为 `note_id` 调用 notes 模块 `get_doc_content` |
| `url_info.url` 非空                                     | 用 `url` + `headers`（如有）请求原文                              |
| `url_info` 为空，或请求失败，或 `code≠0`                | 提示用户「请使用ima客户端查看原文」                               |

**强制下载并指定文件名**：当需要将 `url_info.url` 返回的链接作为下载链接（而非在线预览）时，可在 URL 后追加以下查询参数：

```
response-content-type=application/octet-stream&response-content-disposition=attachment;filename="<desired_filename>"
```

示例：用户要求"导出"或"下载"某个知识库文件时，将 `get_media_info` 返回的 `url` 拼接上述参数，即可让浏览器/客户端以指定文件名下载，而非在线打开。

---

## 分页

所有列表/搜索接口使用**游标分页**：首次 `cursor: ""`，检查 `is_end`，用 `next_cursor` 翻页，`is_end=true` 停止。

## 响应处理

统一结构 `{ "code": 0, "msg": "...", "data": { ... } }`。`code=0` 成功；`code≠0` 直接展示 `msg` 给用户。

## 用户体验

- **隐藏内部 ID**：面向用户展示中**永远不要暴露** `knowledge_base_id`、`media_id`、`folder_id`。使用知识库名称、文件标题、文件夹名称。
- **精简进度**：不要逐步暴露内部操作（"正在创建媒体…正在上传 COS…"）。只报告：
  - 上传文件：`"正在上传 report.pdf…"` → `"已添加到知识库「产品文档库」✓"`
  - 添加网页：`"正在添加…"` → `"已添加到「产品文档库」✓"`
  - 失败时展示 `msg`
- **批量操作**：汇总结果，如 `"3 个文件已添加到「产品文档库」，1 个失败（data.xlsx: 文件大小超限）"`
- **格式化展示**：

  **知识库列表**（`search_knowledge_base` / `get_addable_knowledge_base_list`）：

  > 搜索知识库后，用返回的 ID 列表调用 `get_knowledge_base` 获取描述信息，一并展示。

  ```
  📚 搜索结果（共 3 个知识库）：
  1. **产品文档库** — 存放产品相关的所有文档资料
  2. **技术方案库** — 各项目技术方案汇总
  3. **竞品分析库**
  ```

  **知识库内容列表**（`get_knowledge_list`）：

  ```
  📂 知识库「产品文档库」内容：
  📁 设计文档/          (3 个文件, 1 个子文件夹)
  📁 会议纪要/          (12 个文件)
  📄 产品需求文档.pdf
  📄 技术方案.docx
  📄 数据分析.xlsx
  --- 第 1 页，还有更多内容 ---
  ```

  **搜索结果**（`search_knowledge`）：

  ```
  🔍 在知识库「产品文档库」中搜索「排期」的结果：

  1. 📄 Q1排期表.xlsx (文件夹: 项目管理/)
     > ...包含**排期**计划的详细信息...
  2. 📄 开发排期讨论.pdf (文件夹: 会议纪要/)
  3. 📁 排期模板/ (文件夹: 根目录)
  ```

  **知识库详情**（`get_knowledge_base`）：

  ```
  📚 产品文档库
  📝 描述：存放产品相关的所有文档资料
  💡 推荐问题：
     - 最新的产品需求是什么？
     - 技术方案有哪些？
  ```

## 注意事项

- `get_knowledge_base` 接受 1-20 个 ID；单个 ID 也需包装为数组
- **知识库 ID 形如 `ima_kb_XXXXXXXX`**：旧的 base64 式 ID 会返回 `220004`，此时不要重试，用 `search_knowledge_base` 按名称重新获取
- **文件夹是知识条目的一种**：`get_knowledge_list` / `search_knowledge` 返回里 `media_type=99` 即文件夹，取其 `media_id` 当 `folder_id`
- `search_knowledge_base` 的条目字段是 `kb_id` / `kb_name`（兼容 `id` / `name`），并带 `content_count` / `member_count` / `description`，展示知识库列表时可直接用
- 列表接口会把长标题截断成约 40 字，判重或精确匹配标题时要注意；重名条目会被系统追加 `_YYMMDDHHmmss_N.` 后缀
- `get_knowledge_list` 传 `tags` 后范围是整个知识库，`folder_id` 被忽略；标签名区分大小写，精确匹配
- `search_knowledge` 实测不返回 `is_end` / `next_cursor`，调用一次即可
- 文件夹（`media_type=99`）不能打标签；标签名长度 1–25 个字符
- 文件扩展名必须正确提取，用于 `media_type` 检测和 `file_ext` 字段（无点号，如 `pdf`）
- COS 上传时 `--content-type` 应传入文件的实际 MIME 类型，非 `application/octet-stream`
- 当用户提供 URL 添加到知识库时，必须先检测是否文件型 URL → see `references/api.md §URL Type Detection`
- MediaType 枚举和文件大小限制 → see `references/api.md §MediaType` and `§文件大小限制`
