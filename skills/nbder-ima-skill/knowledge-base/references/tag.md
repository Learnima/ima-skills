# 标签管理（扩展接口）

> 这 5 个接口不在官方 ima-skills 1.1.10 的文档里，参数定义取自 ima 官方沙箱技能 `ima-knowledge` 的文档，并于 2026-12-04 用真实凭证验证过一轮完整流程（新建 → 重命名 → 移除 → 删除）。调用方式与其他接口相同，走 `ima_api`（见根目录 `SKILL.md` 的 API 调用模板）。

## 适用场景

| 用户意图 | 接口 | 读/写 |
| --- | --- | --- |
| 给文件打标签（标签不存在时自动创建） | `tag_add` | 写 |
| 从文件上移除某个标签（不删除标签本身） | `tag_remove` | 写 |
| 列出 / 搜索知识库中的所有标签 | `tag_list` | 读 |
| 查看某个文件有哪些标签 | `get_knowledge_list` 返回条目的 `tags` 字段 | 读 |
| 按标签筛选文件 | `get_knowledge_list`，请求体传 `tags` | 读 |
| 重命名标签（所有带该标签的文件一起更新） | `tag_rename` | 写 |
| 删除标签（所有文件上该标签的关联一起解除） | `tag_delete` | 写 |
| 替换文件的标签 | `tag_remove` + `tag_add` | 写 |

## 约束

1. **写权限**：写操作要求当前账号在该知识库中的角色是创建者、协作成员或管理员。调用前用 `search_knowledge_base` 确认 `role_type`；是「普通成员」时不要调用写接口，直接告知用户没有权限。（「普通成员调用会返回 `220030`」来自 ima-knowledge 文档，未实测。）
2. **名称二次校验**：5 个接口都接受 `kb_name`，`tag_add` / `tag_remove` 还接受 `item_name`。只要知道名称就必须传：名称与 ID 不匹配时返回 `220001`（`知识库名称不匹配` / `文件名称不匹配`），并且不会写入任何数据。不要为了绕过校验而省略这些参数。
3. **标签名长度**：1–25 个字符。`tag_add` 与 `tag_remove` 实测超长返回 `code=51`（`value length must be between 1 and 25 runes`）；`tag_rename` / `tag_delete` 的长度校验未单独验证。
4. **重复调用安全**：对同一文件重复 `tag_add` 已有的标签、`tag_remove` 文件上没有的标签、`tag_delete` 不存在的标签，都直接返回成功，超时后可以放心重试。
5. **文件夹不能打标签**（`media_type=99`）。
6. **ID 原样使用**：`knowledge_base_id`、`item_id` 必须原样传入其他接口返回的值，不要去掉前缀、截取或改写。
7. 执行任何写操作前，先满足 [`../SKILL.md`](../SKILL.md) 的「管理类写操作安全门」。

## 接口详情

### 1. 给文件打标签

POST /openapi/wiki/v1/tag_add

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `item_id` | string | 是 | 文件 ID，即 `get_knowledge_list` 条目的 `media_id` |
| `item_name` | string | 否 | 文件标题，用于二次校验 |
| `tag_name` | string | 是 | 标签名称，1–25 个字符；不存在时自动创建 |

返回：`data` 为空对象，`code=0` 即成功。

```bash
ima_api "openapi/wiki/v1/tag_add" '{
  "knowledge_base_id": "<kb_id>",
  "kb_name": "产品文档库",
  "item_id": "<media_id>",
  "item_name": "产品需求文档.pdf",
  "tag_name": "需求"
}'
```

`item_name` 应使用完整标题。列表接口返回的 `title` 可能被截断，拿不到完整标题时省略 `item_name`，不要传截断后的值。

---

### 2. 从文件移除标签

POST /openapi/wiki/v1/tag_remove

只解除该文件与标签的关联；标签本身和其他文件上的关联都保留。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `item_id` | string | 是 | 文件 ID |
| `item_name` | string | 否 | 文件标题，用于二次校验 |
| `tag_name` | string | 是 | 要移除的标签名称，1–25 个字符 |

返回：`data` 为空对象，`code=0` 即成功。

---

### 3. 列出 / 搜索标签

POST /openapi/wiki/v1/tag_list

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `keyword` | string | 否 | 按标签名关键词过滤；不传则列出所有标签 |
| `cursor` | string | 否 | 分页游标，首次不传；翻页时填入上一次返回的 `next_cursor` |
| `limit` | uint64 | 是 | 每页数量，最大 100。实测不传会返回 `220001 参数错误` |

返回字段（`data` 内）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `items` | `{ tag_name: string }[]` | 标签列表 |
| `is_end` | bool | 是否到达列表末尾 |
| `next_cursor` | string | 下页游标 |

```bash
# 列出知识库里的全部标签
ima_api "openapi/wiki/v1/tag_list" '{"knowledge_base_id": "<kb_id>", "limit": 50}'

# 检查某个标签是否存在
ima_api "openapi/wiki/v1/tag_list" '{"knowledge_base_id": "<kb_id>", "keyword": "需求", "limit": 50}'
```

---

### 4. 重命名标签

POST /openapi/wiki/v1/tag_rename

所有带旧标签的文件都会改为带新标签。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `old_tag_name` | string | 是 | 旧标签名称 |
| `new_tag_name` | string | 是 | 新标签名称 |

返回：`data` 为空对象，`code=0` 即成功。

**新名称已存在时会自动合并**：旧标签下的文件并入新标签，旧标签被删除，两组原本不同的文件从此归为同一标签。这一行为来自 ima-knowledge 文档，未实测。调用前先用 `tag_list` 加 `keyword` 检查新名称是否已存在；已存在时必须把合并后果告知用户并得到确认。

---

### 5. 删除标签

POST /openapi/wiki/v1/tag_delete

知识库里所有文件上该标签的关联都会被解除，且无法恢复。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `tag_name` | string | 是 | 要删除的标签名称 |

返回：`data` 为空对象，`code=0` 即成功。

调用前用 `get_knowledge_list` 传 `tags: ["<标签名>"]` 查出受影响的文件数量，告诉用户并得到确认后再执行。

---

## 典型工作流：给文件打标签

```bash
# 1. 定位知识库，确认角色不是「普通成员」
ima_api "openapi/wiki/v1/search_knowledge_base" '{"query": "产品文档库", "cursor": "", "limit": 20}'

# 2. 定位文件，拿到 media_id 和完整标题
ima_api "openapi/wiki/v1/search_knowledge" '{"query": "产品需求文档", "knowledge_base_id": "<kb_id>"}'

# 3. 打标签
ima_api "openapi/wiki/v1/tag_add" '{
  "knowledge_base_id": "<kb_id>",
  "kb_name": "产品文档库",
  "item_id": "<media_id>",
  "tag_name": "需求"
}'

# 4. 需要核对结果时，按标签筛选
ima_api "openapi/wiki/v1/get_knowledge_list" '{"knowledge_base_id": "<kb_id>", "cursor": "", "limit": 50, "tags": ["需求"]}'
```
