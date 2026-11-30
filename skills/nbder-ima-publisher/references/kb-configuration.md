# 知识号配置指南

## 知识号 vs 知识库 vs 笔记

| 概念 | API type | 特点 | 用途 |
|------|----------|------|------|
| 我的知识库 | type=1001 | 私有 | 个人资料管理 |
| 共享给我的 | type=1002 | 团队内共享 | 团队协作文档 |
| 订阅知识库（知识号） | type=1003 | **公开订阅** | 对外内容运营（本技能的目标） |
| 付费订阅/旧版加入 | type=3 | 公开订阅 | 盘点时需与 1003 一并统计 |
| 笔记 | - | 私有/可分享 | 个人记录 |

> type 取值来自前端逆向并经 `scripts/count-kb.cjs` 实测。早期文档中的 1004/1005 已不适用。

**关键认知**：IMA 的「知识号」本质上就是「公开订阅知识库」。用户在 IMA 中创建的公开知识库就是知识号，可以被他人订阅和阅读。

## 查询知识号列表

推荐直接用盘点脚本（自带 UserData 解密，无需手动准备 cookie）：

```bash
node scripts/count-kb.cjs              # 默认查 type=1003 + 3
node scripts/count-kb.cjs --json       # JSON 输出
```

或用 SDK（cursor 分页，`getAllKnowledgeBases` 会自动翻完所有页）：

```javascript
const list = await client.getAllKnowledgeBases({ type: 1003 });
```

底层走 **cookie 鉴权域**（不是 OpenAPI 域）：

```
POST https://ima.qq.com/cgi-bin/knowledge_tab_reader/get_knowledge_base_list
{ "params": [{ "type": 1003, "cursor": "", "limit": 50 }] }
```

**返回字段**：
```json
{
  "code": 0,
  "results": [
    {
      "type": 1003,
      "knowledge_base_list": [
        {
          "id": "kb_id_here",
          "basic_info": { "name": "知识号名称", "description": "简介" },
          "statistics": { "member_count": 3, "doc_count": 5 }
        }
      ],
      "is_end": false,
      "next_cursor": "..."
    }
  ]
}
```

分页靠 `next_cursor` 透传，直到 `is_end=true`；没有 `page_index/page_size` 和 `total` 字段。

## 创建新知识号

在 IMA 客户端中操作：创建知识库 → 设为「公开可订阅」。

> 目前 API 不支持直接创建知识号，需在 IMA App 中手动创建。

## 更新知识号信息

```bash
node -e "
const { imaApi } = require('/sandbox/workspace/.ima-skill/ima_api.cjs');
imaApi('openapi/wiki/v1/update_knowledge_base_basic_info', {
  id: '知识库ID',
  current_name: '当前名称',       // 校验字段，必须与当前名称一致
  update_fields: [1, 3, 4],      // 1=名称 2=封面 3=简介 4=推荐问题
  name: '新名称',
  description: '简介内容（≤150字符）',
  recommended_questions: ['推荐问题1', '推荐问题2', '推荐问题3']
}, { forceCheck: false }).then(r => console.log(r));
"
```

### update_fields 值说明

| 值 | 含义 | 对应参数 |
|----|------|---------|
| 1 | 名称 | `name` |
| 2 | 封面图 | `cover_url` |
| 3 | 简介 | `description`（≤150 字符） |
| 4 | 推荐问题 | `recommended_questions`（最多 3 个） |

### 优化建议

1. **名称**：体现专业定位，如「{领域}架构师」「{领域}实战指南」
2. **简介**：一句话说明解决什么问题 + 面向谁，如「专注企业微信部署和运营的最佳实践分享，面向企业管理员和 IT 决策者」
3. **推荐问题**：设为 3 个高频搜索问题，引导用户探索内容

## 发布内容到知识号

发布分两步：

### Step A：创建笔记

```bash
node -e "
const { imaApi } = require('/sandbox/workspace/.ima-skill/ima_api.cjs');
imaApi('openapi/note/v1/import_doc', {
  title: '文章标题',
  content: 'Markdown 正文内容',
  content_format: 1    // 1=Markdown
}, { forceCheck: false }).then(r => console.log(r));
"
```

**返回**：
```json
{
  "errcode": 0,
  "note_id": "7479192199379573"   // 笔记 ID
}
```

### Step B：添加到知识库

```bash
node -e "
const { imaApi } = require('/sandbox/workspace/.ima-skill/ima_api.cjs');
imaApi('openapi/wiki/v1/add_knowledge', {
  media_type: 11,                        // 11=笔记
  note_info: {
    content_id: '笔记ID（从 Step A 获取）'
  },
  knowledge_base_id: '知识库ID（知识号的 id）'
}, { forceCheck: false }).then(r => console.log(r));
"
```

### media_type 值说明

| 值 | 含义 |
|----|------|
| 11 | 笔记 |
| 其他 | 文件、图片等（本技能只用笔记类型） |

## kbMap 配置示例

分类到知识号的路由配置在 `config.json` 的 `publisher.kbMap` 段（v2 路由优先读 topics.json 的 `knowledgeBases[]`，kbMap 作为 v1 兼容保留）：

```json
{
  "publisher": {
    "kbMap": {
      "企业微信":    { "kbId": "kb_id_1", "kbName": "企业微信架构师" },
      "WorkBuddy":  { "kbId": "kb_id_2", "kbName": "WorkBuddy 架构师" },
      "一人OPC孵化": { "kbId": "kb_id_3", "kbName": "OPC运营架构师" },
      "AI赋能办公":  { "kbId": "kb_id_4", "kbName": "OpenClaw 架构师" },
      "效率工具":    { "kbId": "kb_id_4", "kbName": "OpenClaw 架构师" }
    }
  }
}
```

多个分类可共用同一个 `kbId`。
