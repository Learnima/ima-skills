# 权限管理（扩展接口）

> 这 3 个接口不在官方 ima-skills 1.1.10 的文档里，参数定义取自 ima 官方沙箱技能 `ima-knowledge` 的文档。**均未实测**：它们会改变谁能查看、导出或加入知识库，首次使用时先在一个测试知识库里验证。调用方式与其他接口相同，走 `ima_api`（见根目录 `SKILL.md` 的 API 调用模板）。

## 适用场景

| 用户意图 | 接口 |
| --- | --- |
| 修改知识库的查看导出权限或加入方式 | `update_knowledge_base_permission` |
| 加入知识库 | `join_knowledge` |
| 修改某些文件的访问状态 | `update_knowledge_access_status` |

## 约束

1. **修改权限会立即影响所有成员**：放宽查看或导出权限后，原本看不到的内容会对其他成员可见。执行前把「改哪一项、从什么改成什么」告诉用户并得到确认。
2. **写权限**：`update_knowledge_base_permission` 和 `update_knowledge_access_status` 要求当前账号在知识库中的角色是创建者、协作成员或管理员，是「普通成员」时不要调用。
3. **名称二次校验**：`update_knowledge_base_permission` 用 `name`，`update_knowledge_access_status` 用 `kb_name`。知道名称时必须传，名称与 ID 不匹配会返回 `220001`，不会写入数据。
4. **ID 原样使用**：`id`、`knowledge_base_id`、`media_id` 必须原样传入其他接口返回的值。
5. 执行前先满足 [`../SKILL.md`](../SKILL.md) 的「管理类写操作安全门」。

## 接口详情

### 1. 修改知识库权限

POST /openapi/wiki/v1/update_knowledge_base_permission

只更新 `update_fields` 里列出的项目。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 知识库 ID |
| `update_fields` | int32[] | 是 | 要更新的项目，至少一个：`1` 查看及导出状态、`2` 加入类型 |
| `name` | string | 否 | 知识库名称，用于二次校验 |
| `visible_export_status` | int32 | 条件必填 | 查看及导出状态，`update_fields` 含 `1` 时必填：`1` 不可查看不可导出、`2` 可查看不可导出、`3` 可查看可导出 |
| `join_type` | int32 | 条件必填 | 加入类型，`update_fields` 含 `2` 时必填：`1` 直接加入、`2` 管理员批准加入、`3` 付费加入 |

返回：`data` 为空对象，`code=0` 即成功。

```bash
ima_api "openapi/wiki/v1/update_knowledge_base_permission" '{
  "id": "<kb_id>",
  "name": "产品文档库",
  "update_fields": [2],
  "join_type": 2
}'
```

---

### 2. 加入知识库

POST /openapi/wiki/v1/join_knowledge

加入公开知识库前，先用 `search_knowledge_base_in_square`（见 [`api.md`](api.md)）按关键词找到它。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 要加入的知识库 ID |
| `name` | string | 是 | 知识库名称 |

返回：`data` 为空对象，`code=0` 即成功。

---

### 3. 修改文件访问状态

POST /openapi/wiki/v1/update_knowledge_access_status

批量设置某些知识库成员对该知识库中文件的查看和导出权限。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `knowledge_base_id` | string | 是 | 知识库 ID |
| `kb_name` | string | 否 | 知识库名称，用于二次校验 |
| `infos` | `{ media_id: string }[]` | 是 | 要设置的文件，最多 10 个 |
| `access_status` | uint32 | 是 | `1` 不可查看不可导出、`2` 可查看不可导出、`3` 可查看可导出 |

返回：`data` 为空对象，`code=0` 即成功。
