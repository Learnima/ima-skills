# 知识库与文件管理（扩展接口）

> 这 6 个接口不在官方 ima-skills 1.1.10 的文档里，参数定义取自 ima 官方沙箱技能 `ima-knowledge` 的文档。**均未实测**：它们会创建或改动无法通过 API 撤回的内容（没有删除知识库、文件夹、文件的接口），首次使用时先在一个测试知识库里验证。调用方式与其他接口相同，走 `ima_api`（见根目录 `SKILL.md` 的 API 调用模板）。

## 适用场景

| 用户意图 | 接口 |
| --- | --- |
| 创建知识库 | `create_knowledge_base` |
| 修改知识库名称、封面、简介、推荐问题 | `update_knowledge_base_basic_info` |
| 创建文件夹 | `create_folder` |
| 重命名文件或文件夹 | `rename_knowledge` |
| 置顶 / 取消置顶 | `set_knowledge_top` |
| 把文件移动到其他知识库或文件夹 | `move_knowledge` |

## 约束

1. **写权限**：要求当前账号在目标知识库中的角色是创建者、协作成员或管理员。调用前用 `search_knowledge_base` 确认 `role_type`，是「普通成员」时不要调用。
2. **没有删除接口**：知识库、文件夹、文件一旦创建就无法通过 API 删除，移动和重命名也没有撤销接口。用户要求删除时，告知需要在 ima 客户端中手动操作，不要寻找或构造删除接口。
3. **名称二次校验**：接口接受的知识库名称参数名字不统一（`kb_name`、`current_name`、`knowledge_base_name`），见各接口的参数表。知道名称时必须传，名称与 ID 不匹配会返回 `220001`，不会写入数据。
4. **ID 原样使用**：`id`、`knowledge_base_id`、`media_id`、`folder_id` 必须原样传入其他接口返回的值。
5. 执行前先满足 [`../SKILL.md`](../SKILL.md) 的「管理类写操作安全门」：创建和移动必须来自用户的明确要求；跨知识库移动前先向用户确认源和目标。

## 接口详情

### 1. 创建知识库

POST /openapi/wiki/v1/create_knowledge_base

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 知识库名称，1–25 个字符，首尾不能是空格 |
| `type` | int | 是 | 知识库类型：`1001` 个人（仅自己可见）、`1002` 共享（可分享给他人）、`1004` 订阅（发布到知识库广场，可被搜索） |
| `cover_url` | string | 否 | 封面图 URL |
| `description` | string | 否 | 简介，最长 150 个字符 |
| `recommended_questions` | string[] | 否 | 推荐问题，最多 3 个，每个 1–1000 个字符 |

返回字段（`data` 内）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 新知识库的 ID |
| `name` | string | 知识库名称 |

```bash
ima_api "openapi/wiki/v1/create_knowledge_base" '{
  "name": "项目资料",
  "type": 1001,
  "description": "项目相关资料归档"
}'
```

---

### 2. 修改知识库基本信息

POST /openapi/wiki/v1/update_knowledge_base_basic_info

只更新 `update_fields` 里列出的字段，其余字段保持不变。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 知识库 ID |
| `update_fields` | int32[] | 是 | 要更新的字段，至少一个：`1` 名称、`2` 封面、`3` 简介、`4` 推荐问题 |
| `current_name` | string | 否 | 当前知识库名称，用于二次校验 |
| `name` | string | 条件必填 | 新名称（1–25 个字符，首尾不能是空格），`update_fields` 含 `1` 时必填 |
| `cover_url` | string | 条件必填 | 新封面 URL，`update_fields` 含 `2` 时必填 |
| `description` | string | 条件必填 | 新简介（最长 150 个字符），`update_fields` 含 `3` 时必填 |
| `recommended_questions` | string[] | 条件必填 | 新的推荐问题（最多 3 个），`update_fields` 含 `4` 时必填 |

返回：`data` 为空对象，`code=0` 即成功。

```bash
ima_api "openapi/wiki/v1/update_knowledge_base_basic_info" '{
  "id": "<kb_id>",
  "current_name": "项目资料",
  "update_fields": [3],
  "description": "项目资料与会议记录"
}'
```

---

### 3. 创建文件夹

POST /openapi/wiki/v1/create_folder

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `name` | string | 是 | 文件夹名称 |
| `folder_id` | string | 否 | 父文件夹 ID，不传则在根目录创建 |
| `folder_name` | string | 否 | 父文件夹名称，用于二次校验 |

返回字段（`data` 内）：`media_id`（string），新文件夹的 ID。

```bash
ima_api "openapi/wiki/v1/create_folder" '{
  "knowledge_base_id": "<kb_id>",
  "kb_name": "产品文档库",
  "name": "项目文档"
}'
```

---

### 4. 重命名文件或文件夹

POST /openapi/wiki/v1/rename_knowledge

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `media_id` | string | 是 | 文件 ID 或文件夹 ID |
| `name` | string | 是 | 新名称 |

返回：`data` 为空对象，`code=0` 即成功。

---

### 5. 置顶 / 取消置顶

POST /openapi/wiki/v1/set_knowledge_top

不适用于个人知识库（名称形如「某某的知识库」的知识库）。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `media_id` | string | 是 | 要置顶或取消置顶的条目 ID |
| `is_top` | bool | 是 | `true` 置顶，`false` 取消置顶 |
| `knowledge_base_name` | string | 否 | 知识库名称，用于二次校验 |

返回：`data` 为空对象，`code=0` 即成功。

---

### 6. 移动文件

POST /openapi/wiki/v1/move_knowledge

把文件从一个知识库移动到另一个知识库，或移动到同一知识库的其他文件夹。**不能移动文件夹。**

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `src_knowledge_base_id` | string | 是 | 原知识库 ID |
| `dst_knowledge_base_id` | string | 是 | 目标知识库 ID |
| `infos` | `{ media_id: string }[]` | 是 | 要移动的文件，最多 10 个 |
| `dst_folder_id` | string | 否 | 目标文件夹 ID，不传则移动到目标知识库的根目录 |
| `src_knowledge_base_name` | string | 否 | 原知识库名称，用于二次校验 |
| `dst_knowledge_base_name` | string | 否 | 目标知识库名称，用于二次校验 |
| `dst_folder_name` | string | 否 | 目标文件夹名称，用于二次校验 |

返回字段（`data` 内）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `move_results` | map\<string, \{ ret_code, err_msg \}> | 以 `media_id` 为键的逐个结果；`ret_code` 为 `0` 表示该文件移动成功，否则看 `err_msg` |

```bash
ima_api "openapi/wiki/v1/move_knowledge" '{
  "src_knowledge_base_id": "<src_kb_id>",
  "src_knowledge_base_name": "产品文档库",
  "dst_knowledge_base_id": "<dst_kb_id>",
  "dst_knowledge_base_name": "归档库",
  "infos": [{ "media_id": "<media_id>" }]
}'
```

逐个检查 `move_results`：`code=0` 不代表每个文件都移动成功。
