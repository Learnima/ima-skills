# IMA知识库 API

> 本文档覆盖官方 ima-skills 1.1.10 文档中的知识库接口，并补充 2026-12 的实测结果。标签、知识库与文件管理、权限三组扩展接口不在官方 1.1.10 文档里，分别见 [`tag.md`](tag.md)、[`manage.md`](manage.md)、[`permission.md`](permission.md)。所有接口均为 HTTP POST + JSON，Base URL `https://ima.qq.com`。

## 目录

- [必读约束](#必读约束)（含 [实测补充（2026-12）](#-实测补充2026-12-01与上方官方文档不一致处以此为准)）
- [快速决策表](#快速决策)
- [数据结构](#数据结构)
- [接口详情](#接口详情)
  - [1. create_media — 创建媒体（获取 COS 上传凭证）](#1-创建媒体)
  - [2. add_knowledge — 添加知识（文件/网页/笔记到知识库）](#2-添加知识)
  - [3. get_knowledge_base — 获取知识库信息](#3-获取知识库信息)
  - [4. get_knowledge_list — 浏览知识库内容](#4-浏览知识库内容)
  - [5. search_knowledge — 搜索知识库内容](#5-搜索知识库内容)
  - [6. search_knowledge_base — 搜索知识库列表](#6-搜索知识库列表)
  - [7. get_addable_knowledge_base_list — 获取可添加的知识库列表](#7-获取可添加的知识库列表)
  - [8. check_repeated_names — 检查文件名重复](#8-检查文件名重复)
  - [9. import_urls — 导入 URL（网页/微信文章）](#9-导入-url)
  - [10. get_media_info — 获取媒体信息（查看/导出原文）](#10-获取媒体信息)
  - [11. search_knowledge_base_in_square — 搜索公开广场的知识库](#11-搜索公开广场的知识库)
- [扩展接口（标签 / 知识库与文件管理 / 权限）](#扩展接口标签--知识库与文件管理--权限)
- [文件夹说明](#文件夹说明)
- [Preflight Check（文件类型检测）](#preflight-check)
- [URL Type Detection（URL 类型识别）](#url-type-detection)
- [文件大小限制](#文件大小限制)
- [响应格式](#响应格式)
- [游标翻页使用规范](#游标翻页使用规范)
- [错误码](#错误码)

## 快速上手

### 上传文件到知识库（3 步）

```bash
# 1. 创建媒体，获取 COS 上传凭证
resp=$(node ima_api.cjs "openapi/wiki/v1/create_media" '{
  "file_name": "report.pdf",
  "file_size": 102400,
  "content_type": "application/pdf",
  "knowledge_base_id": "kb_xxx",
  "file_ext": "pdf"
}')
media_id=$(echo "$resp" | jq -r '.data.media_id')

# 2. 上传文件到 COS（用返回的 cos_credential，此处省略 COS 上传代码）

# 3. 添加知识，关联文件
node ima_api.cjs "openapi/wiki/v1/add_knowledge" "{
  \"media_type\": 1,
  \"media_id\": \"$media_id\",
  \"title\": \"report.pdf\",
  \"knowledge_base_id\": \"kb_xxx\",
  \"file_info\": { \"cos_key\": \"...\", \"file_size\": 102400, \"file_name\": \"report.pdf\" }
}"
```

### 添加网页到知识库（1 步）

```bash
node ima_api.cjs "openapi/wiki/v1/import_urls" '{
  "knowledge_base_id": "kb_xxx",
  "folder_id": "kb_xxx",
  "urls": ["https://example.com/article"]
}'
```

### 搜索知识库内容

```bash
node ima_api.cjs "openapi/wiki/v1/search_knowledge" '{
  "query": "项目计划",
  "cursor": "",
  "knowledge_base_id": "kb_xxx"
}'
```

---

## 必读约束

### 🌐 服务信息

- **Base URL **：`https://ima.qq.com`
- **Base Path**：`/openapi/wiki/v1`
- **协议**：HTTP POST，JSON body
- **完整示例**：`POST https://ima.qq.com/openapi/wiki/v1/get_knowledge_base`

### 🔒 认证

所有请求必须携带 Header：

| Header                 | 说明               |
| ---------------------- | ------------------ |
| `ima-openapi-clientid` | Client ID          |
| `ima-openapi-apikey`   | API Key            |
| `Content-Type`         | `application/json` |

### 🧪 实测补充（2026-12-01，与上方官方文档不一致处以此为准）

| 项目 | 文档原说法 | 实测 |
| --- | --- | --- |
| `knowledge_base_id` 格式 | 未说明 | **`ima_kb_XXXXXXXX`**（8 位字母数字）。旧的 base64 式 ID 返回 `code=220004`，**不要用旧 ID 重试**，用 `search_knowledge_base` 按名称重新获取 |
| `search_knowledge_base` 条目字段 | `id` / `name` | **`kb_id` / `kb_name`**，另有 `cover_url`、`member_count`、`content_count`（数字字符串）、`description`、`creator`、`role_type`、`base_type` |
| `get_knowledge_list` 条目字段 | 文件与文件夹两种结构 | 统一为 `{ media_id, media_type, parent_folder_id, tags, title }`；**文件夹 = `media_type=99`**，没有 `folder_id` 键，其 `media_id` 形如 `folder_xxx`，直接作为 `folder_id` 使用 |
| 根目录条目的 `parent_folder_id` | 未说明 | **等于 `knowledge_base_id`**，不是空字符串 |
| `current_path[].file_number` / `folder_number` | int64 | 实测恒为 `"0"` 字符串，不能用来计数 |
| 列表里的 `title` | 完整标题 | 长标题截断为约 40 字 + `..`；重名条目会被系统追加 `_YYMMDDHHmmss_N.` 后缀（如 `_260911000046_1.`） |
| `get_knowledge_list` 请求参数（2026-12-04） | `cursor` / `limit` / `knowledge_base_id` / `folder_id` | 另支持 `tags`（按标签筛选，**范围是整个知识库**，`folder_id` 被忽略，子文件夹内的条目也会返回；空数组等于不筛选）、`knowledge_base_name`、`folder_name`（名称二次校验，不匹配返回 `220001`） |
| `search_knowledge` 的 `cursor` 与分页字段（2026-12-04） | `cursor` 必填；返回 `is_end` / `next_cursor` | `cursor` 可以省略；响应里只有 `info_list`，没有 `is_end` / `next_cursor`。条目字段为 `{ media_id, title, parent_folder_id, highlight_content, media_type }` |
| `search_knowledge_base` 请求参数（2026-12-04） | `query` / `cursor` / `limit` | 另支持 `knowledge_base_id`：按 ID 取单个知识库的信息，此时 `query` 传空字符串 |
| 接口范围（2026-12-04） | 本文的 10 个接口 | 官方 1.1.10 文档不是接口全集：另有标签 5 个、知识库与文件管理 6 个、权限 3 个、公开广场搜索 1 个，见 [`tag.md`](tag.md)、[`manage.md`](manage.md)、[`permission.md`](permission.md) 与本文第 11 节 |

解析响应时两种形状都兼容（`kb_id || id`、`kb_name || name`），文档更新后也不会坏。

---

## 快速决策

| 用户意图                             | 接口                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------- |
| 「上传文件到知识库」                 | [check_repeated_names](#8-检查文件名重复) → [create_media](#1-创建媒体) → COS Upload → [add_knowledge](#2-添加知识) |
| 「上传文件到指定文件夹」             | 先定位文件夹 → 同上（传入 `folder_id`）                                |
| 「添加网页/微信文章到知识库」        | [import_urls](#9-导入-url)                                                          |
| 「获取知识库信息」                   | [get_knowledge_base](#3-获取知识库信息)                                                   |
| 「浏览知识库内容 / 浏览文件夹」      | [get_knowledge_list](#4-浏览知识库内容)（可传 `folder_id` 进入子文件夹）                  |
| 「在知识库中搜索」                   | [search_knowledge](#5-搜索知识库内容)                                                     |
| 「搜索知识库列表」                   | [search_knowledge_base](#6-搜索知识库列表)                                                |
| 「获取可添加的知识库列表」           | [get_addable_knowledge_base_list](#7-获取可添加的知识库列表)                                           |
| 「检查文件名是否重复」               | [check_repeated_names](#8-检查文件名重复)                                                 |
| 「查看原文」「分析原文」「导出原文」 | [get_media_info](#10-获取媒体信息)                                                       |
| 「按标签筛选知识库内容」 | [get_knowledge_list](#4-浏览知识库内容)（传 `tags`） |
| 「按 ID 获取知识库信息」「确认自己在知识库中的角色」 | [search_knowledge_base](#6-搜索知识库列表)（传 `knowledge_base_id`） |
| 「发现公开广场上的知识库」 | [search_knowledge_base_in_square](#11-搜索公开广场的知识库) |
| 「给文件打标签」「标签的增删改查」 | [`tag.md`](tag.md) |
| 「创建知识库」「修改知识库信息」「创建文件夹」「重命名」「置顶」「移动文件」 | [`manage.md`](manage.md) |
| 「修改知识库权限」「加入知识库」「修改文件访问状态」 | [`permission.md`](permission.md) |

---

## 数据结构

### KnowledgeBaseInfo（知识库信息）

| 字段                    | 类型     | 说明          |
| ----------------------- | -------- | ------------- |
| `id`                    | string   | 知识库唯一 ID |
| `name`                  | string   | 知识库名称    |
| `cover_url`             | string   | 封面图 URL    |
| `description`           | string   | 描述          |
| `recommended_questions` | string[] | 推荐问题列表  |

### KnowledgeInfo（知识条目）

`get_knowledge_list` / `search_knowledge` 返回的条目，文件与文件夹共用此结构：

| 字段               | 类型     | 说明                                                       |
| ------------------ | -------- | ---------------------------------------------------------- |
| `media_id`         | string   | 媒体 ID；`media_type=99` 时是文件夹 ID（形如 `folder_xxx`） |
| `media_type`       | int32    | 媒体类型（见 MediaType 枚举；`99` = 文件夹）                |
| `title`            | string   | 标题（列表接口会截断长标题）                               |
| `parent_folder_id` | string   | 所属文件夹 ID；根目录条目此处等于 `knowledge_base_id`       |
| `tags`             | string[] | 标签（文件夹条目恒为空数组；文件、笔记条目可能有值，可用请求参数 `tags` 筛选） |

### FolderInfo（面包屑中的文件夹）

仅出现在 `current_path` 中，用于展示当前路径：

| 字段               | 类型   | 说明                                       |
| ------------------ | ------ | ------------------------------------------ |
| `folder_id`        | string | 文件夹 ID（根目录 = `knowledge_base_id`）  |
| `name`             | string | 文件夹名称                                 |
| `file_number`      | string | 文件数（实测恒为 `"0"`，不可用于计数）     |
| `folder_number`    | string | 子文件夹数（实测恒为 `"0"`，不可用于计数） |
| `parent_folder_id` | string | 父文件夹 ID                                |
| `is_top`           | bool   | 是否置顶                                   |

### AddableKnowledgeBaseInfo（可添加的知识库信息）

| 字段   | 类型   | 说明       |
| ------ | ------ | ---------- |
| `id`   | string | 知识库 ID  |
| `name` | string | 知识库名称 |

### SearchedKnowledgeBaseInfo（搜索到的知识库信息）

| 字段            | 类型   | 说明                               |
| --------------- | ------ | ---------------------------------- |
| `kb_id`         | string | 知识库 ID（形如 `ima_kb_xxxxxxxx`） |
| `kb_name`       | string | 知识库名称                          |
| `cover_url`     | string | 封面图 URL                          |
| `member_count`  | string | 成员数（数字字符串）                |
| `content_count` | string | 条目数（数字字符串）                |
| `description`   | string | 简介                                |
| `creator`       | string | 创建者                              |
| `role_type`     | string | 当前账号角色（如「管理员」）        |
| `base_type`     | string | 库类型（如「我加入的订阅知识库」）  |

> 兼容：若服务端返回旧字段 `id` / `name`，按 `kb_id || id`、`kb_name || name` 取值。

### SearchedKnowledgeInfo（搜索到的知识条目）

| 字段                | 类型   | 说明                       |
| ------------------- | ------ | -------------------------- |
| `media_id`          | string | 媒体 ID                    |
| `title`             | string | 标题                       |
| `parent_folder_id`  | string | 所属文件夹 ID              |
| `highlight_content` | string | 高亮内容（内容匹配时返回） |
| `media_type`        | int32  | 媒体类型（见 MediaType 枚举；2026-12-04 实测返回） |

> 实测 `search_knowledge` 的响应只有 `info_list`，没有 `is_end` / `next_cursor`，不要依赖这两个字段判断是否还有下一页。

### ContentInfo（内容信息）

| 字段         | 类型   | 说明                    |
| ------------ | ------ | ----------------------- |
| `content_id` | string | 内容 ID（网页时为 URL） |

### ImportURLData（URL 导入结果）

| 字段       | 类型   | 说明                    |
| ---------- | ------ | ----------------------- |
| `url`      | string | 导入的 URL              |
| `ret_code` | int32  | 0=成功，非 0=失败       |
| `media_id` | string | 导入成功后返回的媒体 ID |

### URLInfo（访问链接信息）

| 字段      | 类型                  | 说明                                                      |
| --------- | --------------------- | --------------------------------------------------------- |
| `url`     | string                | 访问链接                                                  |
| `headers` | map\<string, string\> | 访问链接所需 header，非空时需在请求 url 时同时传入 header |

### NotebookExtInfo（笔记扩展信息）

| 字段          | 类型   | 说明    |
| ------------- | ------ | ------- |
| `notebook_id` | string | 笔记 ID |

### FileInfo（文件信息）

`add_knowledge` 文件上传时使用：

| 字段               | 类型   | 说明                       |
| ------------------ | ------ | -------------------------- |
| `cos_key`          | string | COS 对象 Key               |
| `file_size`        | uint64 | 文件大小（字节）           |
| `last_modify_time` | int64  | 最后修改时间（秒级时间戳） |
| `password`         | string | 文件密码（如有）           |
| `file_name`        | string | 文件名称                   |

### Credential（COS 上传凭证）

`create_media` 返回，用于上传文件到腾讯云 COS：

| 字段            | 类型   | 说明                       |
| --------------- | ------ | -------------------------- |
| `token`         | string | 临时 TOKEN                 |
| `secret_id`     | string | 临时 Secret ID             |
| `secret_key`    | string | 临时 Secret Key            |
| `start_time`    | int64  | 凭证开始时间（秒级时间戳） |
| `expired_time`  | int64  | 凭证过期时间（秒级时间戳） |
| `appid`         | string | COS AppID                  |
| `bucket_name`   | string | COS 桶名称                 |
| `region`        | string | COS 桶所在区域             |
| `custom_domain` | string | 自定义域名                 |
| `cos_key`       | string | COS 对象 Key               |

### MediaType（媒体类型枚举）

| 值  | 名称           | content_type / 说明                                                                                           |
| --- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | PDF            | `application/pdf`                                                                                             |
| 2   | 网页           | N/A（直接 AddKnowledge，`web_info.content_id=<url>`）                                                         |
| 3   | Word           | `application/msword` / `application/vnd.openxmlformats-officedocument.wordprocessingml.document`              |
| 4   | PPT            | `application/vnd.ms-powerpoint` / `application/vnd.openxmlformats-officedocument.presentationml.presentation` |
| 5   | Excel          | `application/vnd.ms-excel` / `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` / `text/csv` |
| 6   | 微信公众号文章 | N/A（直接 AddKnowledge，`web_info.content_id=<url>`，URL 匹配 `mp.weixin.qq.com/s`）                          |
| 7   | MarkDown       | `text/markdown` / `text/x-markdown` / `application/md` / `application/markdown`                               |
| 9   | 图片           | `image/png`, `image/jpeg`, `image/webp`                                                                       |
| 11  | 笔记           | N/A（直接 AddKnowledge，`note_info.content_id=<doc_id>`）                                                     |
| 12  | AI会话         | N/A（直接 AddKnowledge，`session_info.content_id=<session_id>`）                                              |
| 13  | TXT            | `text/plain`                                                                                                  |
| 14  | Xmind          | `application/x-xmind` / `application/vnd.xmind.workbook` / `application/zip`                                  |
| 15  | 录音           | `audio/mpeg`(mp3), `audio/x-m4a`(m4a), `audio/wav`(wav), `audio/aac`(aac)                                     |
| 16  | 视频解析       | **不支持通过 skill 添加**。Bilibili/YouTube等仅支持在 ima 桌面端内添加进知识库                                |
| 17  | 对话           | 仅出现在返回里（取值来自 ima-knowledge 文档）                                                               |
| 18  | 视频           | 仅出现在返回里（取值来自 ima-knowledge 文档）                                                               |
| 19  | 播客           | 仅出现在返回里（取值来自 ima-knowledge 文档）                                                               |
| 20  | HTML           | `text/html`（.html 文件上传）                                                                          |
| 21  | EPUB           | `application/epub+zip`（.epub 文件上传）                                                               |
| 99  | 文件夹         | 仅出现在 `get_knowledge_list` / `search_knowledge` 的返回里，`media_id` 形如 `folder_xxx`，用作 `folder_id` |

---

## 接口详情

### 1. 创建媒体

POST /openapi/wiki/v1/create_media

**触发场景**：上传文件到知识库的第一步，获取 COS 上传凭证。

#### 请求参数

| 字段                | 类型   | 必填 | 说明                           |
| ------------------- | ------ | ---- | ------------------------------ |
| `file_name`         | string | 是   | 文件名称（最长 1024 字符）     |
| `file_size`         | uint64 | 是   | 文件大小（字节）               |
| `content_type`      | string | 是   | MIME 类型                      |
| `knowledge_base_id` | string | 是   | 知识库 ID                      |
| `file_ext`          | string | 是   | 文件后缀名（无点号，如 `pdf`） |

#### 返回字段

| 字段             | 类型       | 说明         |
| ---------------- | ---------- | ------------ |
| `media_id`       | string     | 媒体 ID      |
| `cos_credential` | Credential | COS 上传凭证 |

---

### 2. 添加知识

POST /openapi/wiki/v1/add_knowledge

**触发场景**：上传文件到知识库的最后一步，或直接添加网页 URL。

#### 请求参数

| 字段                  | 类型        | 必填     | 说明                                    |
| --------------------- | ----------- | -------- | --------------------------------------- |
| `media_type`          | int32       | 是       | 媒体类型                                |
| `media_id`            | string      | 否       | 文件上传时必填，CreateMedia 返回的 ID   |
| `title`               | string      | 是       | 标题                                    |
| `knowledge_base_id`   | string      | 是       | 知识库 ID                               |
| `folder_id`           | string      | 否       | 文件夹 ID（省略则添加到根目录）         |
| `note_info`           | ContentInfo | 否       | 笔记内容信息                            |
| `web_info`            | ContentInfo | 否       | 网页内容信息（media_type=2 时必填）     |
| `web_info.content_id` | string      | 条件必填 | 网页 URL（media_type=2 时必填）         |
| `session_info`        | ContentInfo | 否       | 会话内容信息                            |
| `file_info`           | FileInfo    | 否       | 文件信息（文件上传时必填，见 FileInfo） |

#### 返回字段

| 字段       | 类型   | 说明    |
| ---------- | ------ | ------- |
| `media_id` | string | 媒体 ID |

---

### 3. 获取知识库信息

POST /openapi/wiki/v1/get_knowledge_base

#### 请求参数

| 字段  | 类型     | 必填 | 说明                              |
| ----- | -------- | ---- | --------------------------------- |
| `ids` | string[] | 是   | 知识库 ID 列表（1-20 个，不重复） |

#### 返回字段

| 字段    | 类型                             | 说明           |
| ------- | -------------------------------- | -------------- |
| `infos` | map\<string, KnowledgeBaseInfo\> | 知识库信息映射 |

---

### 4. 浏览知识库内容

POST /openapi/wiki/v1/get_knowledge_list

#### 请求参数

| 字段                | 类型   | 必填 | 说明                          |
| ------------------- | ------ | ---- | ----------------------------- |
| `cursor`            | string | 是   | 游标，首次传空字符串          |
| `limit`             | uint64 | 是   | 数量限制（1-50）              |
| `knowledge_base_id` | string | 是   | 知识库 ID                     |
| `folder_id`         | string | 否   | 文件夹 ID（省略则列出根目录） |
| `tags`              | string[] | 否 | 按标签筛选（2026-12-04 实测，官方文档未列）。传入后**范围是整个知识库**：`folder_id` 被忽略，子文件夹内带该标签的条目也会返回。多个标签是「任一满足」，不存在的标签名不影响结果；标签名区分大小写，精确匹配。传空数组等于不筛选 |
| `knowledge_base_name` | string | 否 | 知识库名称，用于二次校验（2026-12-04 实测）。与 `knowledge_base_id` 不匹配时返回 `220001 知识库名称不匹配`，不返回任何条目 |
| `folder_name`       | string | 否   | 文件夹名称，用于二次校验（2026-12-04 实测）。与 `folder_id` 不匹配时返回 `220001 文件夹名称不匹配` |

#### 返回字段

| 字段             | 类型            | 说明             |
| ---------------- | --------------- | ---------------- |
| `knowledge_list` | KnowledgeInfo[] | 知识条目列表（含 `media_type=99` 的文件夹条目） |
| `is_end`         | bool            | 是否到达列表末尾                         |
| `next_cursor`    | string          | 下页游标                               |
| `current_path`   | FolderInfo[]    | 当前路径（面包屑）                     |
| `searched_tags`  | string[]        | 实测另返回此字段，恒为空数组，可忽略               |

```bash
# 浏览指定文件夹，同时用名称做二次校验
ima_api "openapi/wiki/v1/get_knowledge_list" '{
  "knowledge_base_id": "<kb_id>",
  "knowledge_base_name": "产品文档库",
  "folder_id": "<folder_id>",
  "folder_name": "会议纪要",
  "cursor": "",
  "limit": 20
}'

# 按标签筛选（整个知识库范围内带「需求」或「排期」标签的条目）
ima_api "openapi/wiki/v1/get_knowledge_list" '{
  "knowledge_base_id": "<kb_id>",
  "knowledge_base_name": "产品文档库",
  "tags": ["需求", "排期"],
  "cursor": "",
  "limit": 50
}'
```

---

### 5. 搜索知识库内容

POST /openapi/wiki/v1/search_knowledge

#### 请求参数

| 字段                | 类型   | 必填 | 说明                 |
| ------------------- | ------ | ---- | -------------------- |
| `query`             | string | 是   | 搜索关键词           |
| `knowledge_base_id` | string | 是   | 知识库 ID            |
| `cursor`            | string | 否   | 游标，首次传空字符串。实测可以省略，传与不传结果相同 |
| `knowledge_base_name` | string | 否 | 知识库名称，用于二次校验（2026-12-04 实测）。不匹配时返回 `220001 知识库名称不匹配` |

#### 返回字段

| 字段        | 类型                    | 说明                                                                     |
| ----------- | ----------------------- | ------------------------------------------------------------------------ |
| `info_list` | SearchedKnowledgeInfo[] | 搜索结果（`media_id`, `title`, `parent_folder_id`, `highlight_content`, `media_type`） |

实测响应只有 `info_list`，没有 `is_end` / `next_cursor`（官方文档列出了这两个字段）。

---

### 6. 搜索知识库列表

POST /openapi/wiki/v1/search_knowledge_base

#### 请求参数

| 字段     | 类型   | 必填 | 说明                 |
| -------- | ------ | ---- | -------------------- |
| `query`  | string | 是   | 搜索关键词，传空字符串时列出用户的所有知识库           |
| `cursor` | string | 是   | 游标，首次传空字符串 |
| `limit`  | uint64 | 是   | 数量限制（1-20）     |
| `knowledge_base_id` | string | 否 | 按 ID 取单个知识库的信息（2026-12-04 实测，官方文档未列）。此时 `query` 传空字符串，返回的条目带 `role_type`，可用来确认当前账号在该库中的角色 |

#### 返回字段

| 字段          | 类型                        | 说明                                  |
| ------------- | --------------------------- | ------------------------------------- |
| `info_list`   | SearchedKnowledgeBaseInfo[] | 搜索结果（实测字段 `kb_id`, `kb_name`, `content_count`, `member_count`；兼容旧 `id`, `name`） |
| `is_end`      | bool                        | 是否到达列表末尾                      |
| `next_cursor` | string                      | 下页游标                              |

`role_type` 实测取值有「创建者」「管理员」「普通成员」。执行标签、管理、权限类的写操作前，先用它确认角色：只有创建者、协作成员、管理员可以写入，是「普通成员」时不要调用写接口。

---

### 7. 获取可添加的知识库列表

POST /openapi/wiki/v1/get_addable_knowledge_base_list

**触发场景**：用户想上传文件或添加内容到知识库，但不确定可以添加到哪些知识库时，列出当前用户有权限添加内容的知识库。

#### 请求参数

| 字段     | 类型   | 必填 | 说明                 |
| -------- | ------ | ---- | -------------------- |
| `cursor` | string | 是   | 游标，首次传空字符串 |
| `limit`  | uint64 | 是   | 数量限制（1-50）     |

#### 返回字段

| 字段                          | 类型                       | 说明                   |
| ----------------------------- | -------------------------- | ---------------------- |
| `addable_knowledge_base_list` | AddableKnowledgeBaseInfo[] | 可添加内容的知识库列表 |
| `next_cursor`                 | string                     | 下页游标               |
| `is_end`                      | bool                       | 是否到达列表末尾       |

---

### 8. 检查文件名重复

POST /openapi/wiki/v1/check_repeated_names

**触发场景**：上传文件到知识库前，检查目标知识库（及文件夹）中是否已存在同名文件。仅用于文件类型（media_type 1/3/4/5/7/9/13/14/20/21），不用于网页（2/6）、笔记（11）等。

#### 请求参数

| 字段                | 类型                      | 必填 | 说明                          |
| ------------------- | ------------------------- | ---- | ----------------------------- |
| `params`            | CheckRepeatedNamesParam[] | 是   | 待检查的文件列表（1-2000 个） |
| `knowledge_base_id` | string                    | 是   | 知识库 ID                     |
| `folder_id`         | string                    | 否   | 文件夹 ID（省略则检查根目录） |

**CheckRepeatedNamesParam：**

| 字段         | 类型   | 说明                          |
| ------------ | ------ | ----------------------------- |
| `name`       | string | 文件名称                      |
| `media_type` | int32  | 媒体类型（见 MediaType 枚举） |

#### 返回字段

| 字段      | 类型                       | 说明     |
| --------- | -------------------------- | -------- |
| `results` | CheckRepeatedNamesResult[] | 检查结果 |

**CheckRepeatedNamesResult：**

| 字段          | 类型   | 说明                      |
| ------------- | ------ | ------------------------- |
| `name`        | string | 文件名称                  |
| `is_repeated` | bool   | `true` 表示同名文件已存在 |

---

### 9. 导入 URL

POST /openapi/wiki/v1/import_urls

**触发场景**：添加网页或微信公众号文章到知识库。替代 `add_knowledge` 的 `media_type=2/6` 用法，支持批量导入，服务端自动识别 URL 类型。

#### 请求参数

| 字段                | 类型     | 必填 | 说明                                |
| ------------------- | -------- | ---- | ----------------------------------- |
| `knowledge_base_id` | string   | 是   | 知识库 ID                           |
| `folder_id`         | string   | 是   | 文件夹 ID                           |
| `urls`              | string[] | 是   | URL 列表（1-10 个，每个非空字符串） |

#### 返回字段

| 字段      | 类型                         | 说明                                      |
| --------- | ---------------------------- | ----------------------------------------- |
| `results` | map\<string, ImportURLData\> | URL→结果映射（含 `ret_code`、`media_id`） |

---

### 10. 获取媒体信息

POST /openapi/wiki/v1/get_media_info

**触发场景**：用户想查看原文、分析原文、导出原文时，通过 `media_id` 获取媒体的访问信息。

#### 请求参数

| 字段       | 类型   | 必填 | 说明                |
| ---------- | ------ | ---- | ------------------- |
| `media_id` | string | 是   | 媒体 ID（不可为空） |

#### 响应示例

**成功 — URL 类型媒体：**

```json
{
  "code": 0,
  "msg": "success",
  "data": {
    "media_type": 1,
    "url_info": {
      "url": "https://example.com/file.pdf",
      "headers": {
        "Authorization": "Bearer xxx"
      }
    }
  }
}
```

**成功 — 笔记类型媒体（media_type=11）：**

```json
{
  "code": 0,
  "msg": "success",
  "data": {
    "media_type": 11,
    "notebook_ext_info": {
      "notebook_id": "abc123"
    }
  }
}
```

**成功 — 不可访问（无 url_info）：**

```json
{
  "code": 0,
  "msg": "success",
  "data": {
    "media_type": 1
  }
}
```

**失败：**

```json
{
  "code": 110001,
  "msg": "参数非法",
  "data": {}
}
```

#### 返回字段（`data` 内）

| 字段                | 类型            | 说明                                                                                              |
| ------------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| `media_type`        | int32           | 媒体类型（见 MediaType 枚举）                                                                     |
| `url_info`          | URLInfo         | 访问链接信息，非笔记类型时填写（见 [URLInfo](#urlinfo访问链接信息)）                              |
| `notebook_ext_info` | NotebookExtInfo | 笔记扩展信息，`media_type=11`（笔记）时填写（见 [NotebookExtInfo](#notebookextinfo笔记扩展信息)） |

#### 响应分支说明

| 场景                                   | 响应特征                                                             | 处理方式                                                                     |
| -------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 媒体可通过 URL 访问                    | `code=0`，`data.url_info` 存在，`url` 非空                           | 使用 `url` 和 `headers`（如有）请求原文内容                                  |
| 媒体是笔记类型                         | `code=0`，`data.media_type=11`，`notebook_ext_info.notebook_id` 存在 | 将 `notebook_id` 作为 `note_id` 调用 notes 模块的 `get_doc_content` 获取内容 |
| 媒体不可访问（无 URL 或 URL 请求失败） | `code=0`，`data.url_info` 为空，或请求 `url` 返回非 200 状态         | 提示用户「请使用ima客户端查看原文」                                          |
| API 调用失败                           | `code≠0`                                                             | 将 `msg` 展示给用户                                                          |

---

### 11. 搜索公开广场的知识库

POST /openapi/wiki/v1/search_knowledge_base_in_square

**触发场景**：按关键词查找用户尚未加入的公开知识库。与 `search_knowledge_base` 不同，这里搜索的是知识库广场。参数定义取自 ima-knowledge 文档，2026-12-04 实测可用。

#### 请求参数

| 字段     | 类型   | 必填 | 说明                 |
| -------- | ------ | ---- | -------------------- |
| `question` | string | 是   | 搜索关键词           |
| `cursor` | string | 是   | 游标，首次传空字符串 |
| `limit`  | uint64 | 是   | 数量限制（1-20）     |

#### 返回字段

| 字段          | 类型 | 说明 |
| ------------- | ---- | ---- |
| `items` | SquareKnowledgeBaseInfo[] | 搜索结果 |
| `next_cursor` | string | 下页游标；**为空表示没有更多数据** |

SquareKnowledgeBaseInfo：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `kb_id` | string | 知识库 ID |
| `kb_name` | string | 知识库名称 |
| `member_count` | string | 加入人数（数字字符串） |
| `content_count` | string | 内容数量（数字字符串） |
| `creator` | string | 创建者名称 |
| `match_reasons` | int32[] | 匹配原因：`0` 未定义、`1` 匹配知识库名称、`2` 匹配简介、`3` 匹配创建者名称、`4` 匹配媒体标题 |

此接口没有 `is_end` 字段，以 `next_cursor` 为空作为翻页终止条件，与其他接口不同。

```bash
ima_api "openapi/wiki/v1/search_knowledge_base_in_square" '{"question": "产品设计", "cursor": "", "limit": 20}'
```

---

## 扩展接口（标签 / 知识库与文件管理 / 权限）

以下接口不在官方 ima-skills 1.1.10 的文档里，参数定义取自 ima 官方沙箱技能 `ima-knowledge`，各自有独立的参考文档：

| 文档 | 接口 | 实测情况 |
| --- | --- | --- |
| [`tag.md`](tag.md) | `tag_add`、`tag_remove`、`tag_list`、`tag_rename`、`tag_delete` | 2026-12-04 完整验证（新建、重命名、移除、删除） |
| [`manage.md`](manage.md) | `create_knowledge_base`、`update_knowledge_base_basic_info`、`create_folder`、`rename_knowledge`、`set_knowledge_top`、`move_knowledge` | 未实测 |
| [`permission.md`](permission.md) | `update_knowledge_base_permission`、`join_knowledge`、`update_knowledge_access_status` | 未实测 |

执行这些接口前，先读 [`../SKILL.md`](../SKILL.md) 的「管理类写操作安全门」。

ima-knowledge 文档还列有 `export_media_for_ima_sandbox`（导出媒体）。用普通 API Key 调用返回 `220030 无权限访问该接口`，只限 ima 沙箱使用，本技能不提供；导出原文请用 `get_media_info`。

---

## 文件夹说明

知识库内容以文件夹层级结构组织。文件夹是一种特殊的知识条目：

- `get_knowledge_list` 返回结果中同时包含 **文件** 和 **文件夹**：文件夹是 `media_type=99` 的条目（没有 `folder_id` 键），取其 `media_id` 作为 `folder_id`；`current_path` 字段是当前路径的面包屑（`FolderInfo[]`）
- 根目录下的条目，其 `parent_folder_id` 等于 `knowledge_base_id`
- `search_knowledge` 搜索结果中也会包含匹配的文件夹
- 所有支持 `folder_id` 参数的接口（`add_knowledge`、`import_urls`、`get_knowledge_list`、`check_repeated_names`），省略 `folder_id` 则操作根目录。**根目录的 folder_id 等于 knowledge_base_id**，当接口要求 `folder_id` 必填时（如 `import_urls`），传 `knowledge_base_id` 的值即可表示根目录
- **定位文件夹**：当用户只提供文件夹名称时，使用 `search_knowledge` 按名称搜索，或用 `get_knowledge_list` 逐级浏览，从返回结果中找到目标文件夹的 ID

---

## Preflight Check

使用 `scripts/preflight-check.cjs` 脚本在上传前完成原始文件的类型、图片真实签名和大小校验。脚本按以下优先级解析声明类型；图片还必须通过 MIME/扩展名与真实签名一致性校验：

1. **`--content-type` 已提供且可识别** → content-type 优先，直接使用
2. **`--content-type` 不可识别** → 回退到扩展名
3. **未提供 `--content-type`** → 使用扩展名
4. **两者都无法识别** → 拒绝处理

```bash
# 有扩展名（自动推断）
node "$SKILL_DIR/knowledge-base/scripts/preflight-check.cjs" --file report.pdf

# 无扩展名或扩展名不可识别（需传入 content-type）
node "$SKILL_DIR/knowledge-base/scripts/preflight-check.cjs" --file downloaded_file --content-type application/pdf
```

---

## URL Type Detection

添加 URL 到知识库时，需根据 URL 模式和 Content-Type 判断类型。

**1. Content-Type 为 `text/html` 时，按 URL 模式区分：**

| URL 模式                                            | media_type | 类型           | 处理方式                                                  |
| --------------------------------------------------- | ---------- | -------------- | --------------------------------------------------------- |
| 匹配 `mp.weixin.qq.com/s/` 或 `mp.weixin.qq.com/s?` | 6          | 微信公众号文章 | 使用 `import_urls`                                        |
| 以 `https://www.bilibili.com/video/` 开头           | ❌ 16      | 视频网页       | **不支持**，告知用户「仅支持在 ima 桌面端内添加进知识库」 |
| 以 `https://www.youtube.com/watch` 开头             | ❌ 16      | 视频网页       | **不支持**，告知用户「仅支持在 ima 桌面端内添加进知识库」 |
| 以 `file://` 开头                                   | ❌         | 本地 HTML      | **不支持**，告知用户「仅支持在 ima 桌面端内添加进知识库」 |
| 其他 `text/html` 页面                               | 2          | 普通网页       | 使用 `import_urls`                                        |

**2. Content-Type 为文件类型时**：按 MediaType 枚举表处理。

**3. 其他**：告知用户该类型不被支持。

**已知文件型 URL 模式**：

- `arxiv.org/pdf/*` → PDF
- `*.pdf`、`*.docx`、`*.pptx`、`*.xlsx` 结尾 → 对应文件类型
- GitHub raw 文件链接 → 按扩展名判断

**文件名推断优先级**：Content-Disposition header → URL path → last URL segment + Content-Type extension

---

## 文件大小限制

上传前必须校验文件大小，超限文件应在上传前拦截：

| 文件类型                         | media_type     | 最大大小 |
| -------------------------------- | -------------- | -------- |
| Excel、TXT、Xmind、Markdown、HTML | 5/13/14/7/20   | 10 MB    |
| 图片                             | 9              | 30 MB    |
| EPUB                             | 21             | 50 MB    |
| PDF、Word、PPT、音频及其他       | 1/3/4/15 等    | 200 MB   |

网页（2/6）、笔记（11）等非文件类型无大小限制。音频文件额外限制：最长 2 小时。

---

## 响应格式

所有 API 返回统一结构：

```json
{
  "code": 0,
  "msg": "成功",
  "data": { ... }
}
```

- `code=0`：成功，从 `data` 提取业务字段
- `code≠0`：失败，**直接将 `msg` 展示给用户**，无需自行翻译错误码

---

## 游标翻页使用规范

1. **首次请求**：`cursor` 传空字符串 `""`
2. 检查返回的 `is_end`：`false` 表示还有更多数据
3. 将返回的 `next_cursor` 作为下次请求的 `cursor`
4. `is_end = true` 时停止翻页

例外：

- `search_knowledge` 实测不返回分页字段，调用一次即可
- `search_knowledge_base_in_square` 没有 `is_end`，以 `next_cursor` 为空作为终止条件

---

## 错误码

| 错误码 | 说明         | 建议处理                 |
| ------ | ------------ | ------------------------ |
| 0      | 成功         | —                        |
| 110001 | 参数非法     | 检查请求参数（详见 msg） |
| 110002 | 配置非法     | 检查服务配置             |
| 110010 | 下游网络错误 | 可重试                   |
| 110011 | 下游逻辑错误 | 不可重试，详见 msg       |
| 110012 | 接口无效     | 检查接口路径             |
| 110013 | 客户端取消   | 检查请求是否超时         |
| 110020 | 安全打击     | 检查内容是否违规         |
| 110021 | 请求频控     | 降低请求频率后重试       |
| 110030 | 无权限       | 确认操作权限             |
| 200002 | 鉴权失败     | 检查 Client ID / API Key 是否正确，或用 `--debug` 查看凭证来源 |
| 220004 | knowledge_base_id 失效或为旧格式 | **不要用该 ID 重试**。当前格式为 `ima_kb_XXXXXXXX`；用 `search_knowledge_base` 按名称重新获取后再调用 |
| 51 | 参数校验失败 | 按 `msg` 调整参数。实测标签名不在 1–25 个字符内时返回此码 |
| 220001 | 参数错误，或名称二次校验不匹配 | 看 `msg`：`知识库名称不匹配` / `文件夹名称不匹配` / `文件名称不匹配` 表示传入的名称与 ID 不是同一个对象，重新核对后再调用；`参数错误` 表示缺了必填参数（如 `tag_list` 不传 `limit`） |
| 220030 | 无权限 | 两种情况：接口未对当前 API Key 开放（如 `export_media_for_ima_sandbox`，实测），或当前账号在该知识库中是普通成员却执行了写操作（来自 ima-knowledge 文档，未实测） |

### 错误处理流程

```
API 调用
  │
  ├─ 进程非 0 退出（stderr 有 JSON）→ 脚本执行错误
  │   ├─ code=-100 → 程序错误（凭证缺失/参数非法/网络），msg 可直接展示给用户
  │   └─ code=-200 → skill 需更新，按 stdout 中 instruction 引导用户更新
  │
  └─ 进程正常退出（stdout 有 JSON）→ 业务响应
      ├─ code=0    → 成功，从 data 提取字段
      └─ code≠0    → 业务错误，直接将 msg 展示给用户
```

### 常见问题

| 问题 | 原因 | 解决方案 |
|---|---|---|
| `skill auth failed` (200002) | 凭证无效或过期 | 用 `--debug` 查看凭证来源；重新获取 Client ID/API Key |
| `参数非法` (110001) | 请求体字段缺失或类型错误 | 对照接口文档检查请求参数 |
| `请求频控` (110021) | 短时间大量请求 | 降低请求频率，间隔 1 秒重试 |
| `无权限` (110030) | 知识库 ID 无权访问 | 确认 knowledge_base_id 属于当前账号 |
| `invalid or outdated knowledge_base_id` (220004) | 用了旧格式 / 已失效的知识库 ID（常见于 2026-08 之前保存的配置） | 用 `search_knowledge_base` 按名称重新获取 `ima_kb_` 格式的 ID，更新配置后再调用 |
| 上传文件中文乱码 | PowerShell 5.1 编码问题 | 见 SKILL.md 的 PowerShell 5.1 环境检测章节 |
