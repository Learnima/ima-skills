# 工作流复盘 & 提示词记录

## 项目背景

用户是微信公众号「鸿爪派」运营者，同时也是 IMA 知识号的运营者。用户的需求原话：

> "我很懒，基本上不写字识号。所以，你需要定一个定时任务，每天写一篇，发一篇"

目标：全自动经营 IMA 知识号，零人工干预。

## 工作流全景（7 步）

### Step 0 · 环境准备

**关键决策**：
- 认证方式选择：平台环境变量 vs 用户手动凭证 → 最终选择平台环境变量（`$IMA_OPENAPI_CLIENTID` / `$IMA_OPENAPI_APIKEY`），因为用户手动凭证已失效
- IMA Skill 安装：选择 v1.1.7（最新版），从 `https://app-dl.ima.qq.com/skills/ima-skills-1.1.7.zip` 下载
- AI 生成 API：选择 Agnes AI（免费、OpenAI 兼容协议、已有 API Key）

**使用的提示词**：
```
请安装 ima 技能
下载地址：https://app-dl.ima.qq.com/skills/ima-skills-1.1.7.zip
API Key 获取：https://ima.qq.com/agent-interface
```

### Step 1 · 发现知识号

**关键决策**：
- IMA 知识号 = 公开订阅知识库（type=1004），不是普通知识库也不是笔记
- 通过 `get_knowledge_base_list` API 查询 type=1004 的订阅知识库
- **踩坑**：分页查询第一页只返回了 3 个，实际有 4 个。用户发现后纠正："是四个知识号 为什么你只搞出来三个呢"

**使用的提示词**：
```
我想让你帮我经营知识号 ... 主要就三个方向：1. 企业微信的使用用法等。
2. Work Body 的使用用法和技巧等。3. 一人 OPC 孵化和政策指导。
当然，还有很多是我没有考虑到的方向，你都可以放进去
```

**后续纠正**：
```
我是希望让你写在知识号里面，而不是知识库，也不是笔记。
```

### Step 2 · 优化知识号

**关键决策**：
- 使用 `update_knowledge_base_basic_info` API 更新名称、简介、推荐问题
- update_fields 值：1=名称, 2=封面, 3=简介, 4=推荐问题
- 推荐问题最多 3 个，简介 ≤150 字符

**使用的提示词**：
```
我的知识号全部是公开的，然后刚刚新建了 3 个知识号，把我所主营的业务全部涵盖了。
现在需要你根据已知的信息和资料，把这个知识号的标题和简介优化一下，并把该填的信息都填一下。
```

**4 个知识号的最终配置**：

| 知识号 | kb_id | 定位 |
|--------|-------|------|
| 企业微信架构师 | `H-GMWvaQuk0UdTqMQkfXwLFlhUCuCVYThrftjnMbNAI=` | 企业微信使用教程和最佳实践 |
| WorkBuddy 架构师 | `PfUZtBtcrG9gToZ0wmafesxYiza93Q2Jg9d8SIEELDo=` | WorkBuddy 智能办公助手使用技巧 |
| OpenClaw 架构师 | `03gFCfONAe-cEWXcnoOgUULT6v8gW4cTOcvTwQQljHI=` | AI 赋能办公和效率工具 |
| OPC运营架构师 | `98pls37WMPkEZMSckKZL3AefDpo8cnKPH8ujCSm58zA=` | 一人公司孵化政策指导 |

### Step 3 · 选题池设计

**关键决策**：
- 按 5 大业务方向设计 34 个主题
- 每个主题包含 category、title、prompt（详细写作指令）
- Prompt 要求包含：内容结构编号、具体操作步骤、字数要求、受众定位

**选题分布**：
| 分类 | 数量 | 内容方向 |
|------|------|---------|
| 企业微信 | 9 | 打卡、审批、群管理、文档、日程、客户联系、直播、安全 |
| WorkBuddy | 7 | 入门、任务管理、自动化、数据看板、协作、移动端、集成 |
| 一人OPC孵化 | 9 | 注册、税务、财务、补贴、社保、品牌、数字游民、副业 |
| AI赋能办公 | 4 | AI Agent、工具盘点、公文写作、ChatGPT技巧 |
| 效率工具 | 5 | 知识管理、协作工具、自动化、时间管理、远程办公 |

### Step 4 · 分类路由映射

**关键决策**：
- 建立 KB_MAP 字典，category → (kb_id, kb_name)
- AI赋能办公 和 效率工具 都路由到 OpenClaw 架构师
- 兜底逻辑：未知分类默认发到第一个 KB_MAP 条目

### Step 5 · 自动发文

**System Prompt（AI 角色）**：
```
你是一位资深的办公效率和企业数字化领域的专栏作者，擅长写实用、接地气的教程文章。
你的文章风格：通俗易懂、干货满满、有具体操作步骤、有真实案例。
输出格式为 Markdown，包含标题（#）、小标题（##）、列表、加粗等格式。
不要在文章末尾添加'免责声明'或'编者按'等额外内容。
```

**User Prompt（文章生成）**：
```
请写一篇文章，标题为《{title}》，所属栏目：{category}。

写作要求：
{topic.prompt}

直接输出 Markdown 正文，开头用 # 标题。
```

**AI 参数**：
- temperature: 0.8（保证文章多样性）
- max_tokens: 4096
- 重试策略：429 限流时等待 10s × (attempt+1)，最多 3 次

### Step 6 · 定时任务

**关键决策**：
- cron 每天 10:00 执行
- 优先使用 crontab 命令，回退到直接写 /var/spool/cron/crontabs/root
- run_daily.sh 作为 cron 入口，封装日志输出

### Step 7 · 沙箱恢复

**关键决策**：
- /sandbox/workspace/ 跨会话持久化，~（home）不持久化
- IMA 凭证由平台环境变量自动提供，恢复时无需额外操作
- enable_autopost.sh 验证文件 → 配置 cron → 启动进程

## 核心数据流

```
topics.json → [选题轮转] → topic{category,title,prompt}
                                 ↓
                          [AI 生成] → Markdown 文章
                                 ↓
                    [KB_MAP 路由] → kb_id, kb_name
                                 ↓
                  [import_doc API] → note_id
                                 ↓
                 [add_knowledge API] → 发布到知识号
                                 ↓
                      [state.json] → 记录进度
```

## 实际验证

- ✅ 2026-07-04 首次发文成功：《企业微信打卡功能详解》发布到知识号
- ✅ AI 生成的文章质量良好：约 2751 字符（7007 字节，93 行），结构完整，有操作步骤和案例
- ✅ 选题轮转、状态管理、分类路由全部正常工作
- ⚠️ 首篇文章因路由功能尚未实现，发到了 WorkBuddy 架构师而非企业微信架构师（已修复路由逻辑）
