---
name: nbder-ima-skill
description: |
  基于腾讯官方 ima-skills 二次开发的 IMA OpenAPI 技能，可独立安装，无需另装官方包。支持笔记管理和知识库操作。
  当用户提到知识库、资料库、笔记、备忘录、记事，或者想要上传文件、添加网页到知识库、
  搜索知识库内容、搜索/浏览/创建/编辑笔记时，使用此 skill。
  管理知识库及其内容时也使用此 skill：给文件打标签或管理标签、按标签筛选、创建知识库或文件夹、
  重命名、置顶、移动文件、修改知识库权限、加入知识库。
  即使用户没有明确说"知识库"或"笔记"，只要意图涉及文件上传到知识库、网页收藏、
  知识搜索、个人文档存取（如"帮我记一下"、"搜一下知识库里有没有XX"），也应触发此 skill。
metadata:
  version: 1.1.10
  homepage: https://ima.qq.com
  openclaw:
    emoji: 🔧
    requires:
      env:
        - IMA_OPENAPI_CLIENTID
        - IMA_OPENAPI_APIKEY
    primaryEnv: IMA_OPENAPI_CLIENTID
  security:
    credentials_usage: |
      This skill requires user-provisioned IMA OpenAPI credentials (Client ID and API Key)
      to authenticate with the official IMA API at https://ima.qq.com.
      Credentials are ONLY sent to the official IMA API endpoint (ima.qq.com) as HTTP headers.
      The file-upload flow also sends requests to COS endpoints (*.myqcloud.com) using
      short-lived, scoped temporary credentials returned by the IMA API (create_media);
      the user's Client ID / API Key are never sent to COS.
      No credentials are logged, stored in files, or transmitted to any other destination.
    allowed_domains:
      - ima.qq.com
      - '*.myqcloud.com'
---

# nbder-ima-skill

基于腾讯官方 `ima-skills` 的二次开发版本：凭证、接口路径与目录结构保持兼容，**客户端只需安装本技能，不必再安装官方包**。更新走本仓库 `git pull` 后复制整个目录；`meta.json` 已关闭"跟随官方 skill 版本自动更新"，避免把用户引导回官方包。

> **安装前必须先卸载官方 `ima-skill`**：两者触发词完全相同，共存时智能体可能命中官方那份，用到过时的接口说明（不知道 `ima_kb_` ID 格式 / `220004` / `media_type=99` 文件夹），出现"装了新版仍报错"。把旧的 `ima-skill` 目录移到 skills 目录**之外**（留在里面仍会被加载）。步骤见仓库 README「卸载官方 skill」。

Unified IMA OpenAPI skill. Currently supports: **notes**, **knowledge-base**.

## ⛔ 全局规则 — 执行任何操作前阅读

1. **先读对应模块：** 按模块决策表加载 `notes/SKILL.md` 或 `knowledge-base/SKILL.md`；跨模块任务必须按规定顺序读取两个模块。
2. **凭证与请求边界：** IMA 凭证只发送到官方 IMA API；文件上传使用 API 返回的临时 COS 凭证，禁止记录、复用或发送到其他目的地。
3. **原始内容完整性：** 二进制文件上传保持原始内容，不转码；各模块的文件类型、大小、MIME、签名和 URL 来源限制以对应子模块为准。
4. **失败即停：** 任一前置检查、上传或写入接口失败时停止后续依赖步骤，按接口响应中的 `msg` 向用户说明，不用原始 URL 或未校验文件兜底。知识库相关接口返回 `220004` 表示 `knowledge_base_id` 为旧格式或已失效（当前格式 `ima_kb_XXXXXXXX`），需用 `search_knowledge_base` 重新获取，不要用旧 ID 重试。
5. **UTF-8 编码（notes 写入）：** 调用 `import_doc`/`append_doc` 前，`content`、`title` 等所有字符串字段必须校验为合法 UTF-8，否则内容会不可逆乱码。详见 [Detailed UTF-8 Encoding Rules](#detailed-utf-8-encoding-rules)。
6. **PowerShell 5.1：** 如果运行在 PowerShell，首次 API 调用前检测版本；PS 5.1 请求 Body 必须使用 UTF-8 字节数组。详见 [PowerShell 5.1 环境检测](#powershell-51-environment-detection)。
7. **知识库管理类写操作：** 标签、文件夹、重命名、移动、权限接口没有对应的删除或撤销接口（只有标签可以删除）。执行前按 `knowledge-base/SKILL.md` 的「管理类写操作安全门」确认目标、角色与用户意图；删除标签、重命名标签、跨知识库移动和权限修改必须先说明影响范围并得到用户确认。

## 模块决策表

| 用户意图                                                                                   | 模块           | 读取                      |
| ------------------------------------------------------------------------------------------ | -------------- | ------------------------- |
| 搜索笔记、浏览笔记本、获取笔记内容、创建笔记、追加内容、插入图片到笔记                 | notes          | `notes/SKILL.md`          |
| 上传文件、添加网页链接、搜索知识库、浏览知识库内容、获取知识库信息、获取可添加的知识库列表 | knowledge-base | `knowledge-base/SKILL.md` |
| 查看原文、分析原文、导出原文（需要 media_id）                                              | knowledge-base | `knowledge-base/SKILL.md` |
| 给文件打标签、管理标签、按标签筛选、创建知识库或文件夹、重命名、置顶、移动文件、修改权限、加入知识库 | knowledge-base | `knowledge-base/SKILL.md` |

### ⚠️ 易混淆场景

| 用户说的                                                 | 实际意图                 | 正确路由                                                    |
| -------------------------------------------------------- | ------------------------ | ----------------------------------------------------------- |
| "把这段内容添加到知识库XX里的笔记YY"                     | 往已有**笔记**追加内容   | **notes** — 先搜索笔记获取 `note_id`，再用 `append_doc`     |
| "把这个写到XX笔记里"、"记到XX笔记"                       | 往已有**笔记**追加内容   | **notes** — `append_doc`                                    |
| "把这篇笔记添加到知识库"                                 | 将笔记关联到**知识库**   | **knowledge-base** — `add_knowledge` with `media_type=11`   |
| "上传文件到知识库"                                       | 上传**文件**到知识库     | **knowledge-base** — `create_media` → COS → `add_knowledge` |
| "新建一篇笔记记录这些内容"                               | **创建**新笔记           | **notes** — `import_doc`                                    |
| "帮我记一下"、"记录一下"、"保存为笔记"（未指定已有笔记） | 意图不明确，**需要确认** | **notes** — 先询问用户是创建新笔记还是追加到哪篇已有笔记    |
| "添加到笔记里"（未指定具体哪篇）                         | 意图不明确，**需要确认** | **notes** — 先询问用户是创建新笔记还是追加到哪篇已有笔记    |

### ⚠️ 跨模块任务 — 必须读取两个子模块

某些意图跨越 notes 和 knowledge-base 两个模块。**不要只读取一个子模块就开始执行**，必须先读取两个模块的 SKILL.md 再按顺序操作。

| 用户说的                             | 实际流程                                      | 读取顺序                                               |
| ------------------------------------ | --------------------------------------------- | ------------------------------------------------------ |
| "把知识库里的XX内容记到笔记"         | KB 搜索/读取 → Notes 创建/追加                | 先读 `knowledge-base/SKILL.md` → 再读 `notes/SKILL.md` |
| "查看原文"（知识库中的笔记类型媒体） | KB `get_media_info` → Notes `get_doc_content` | 先读 `knowledge-base/SKILL.md` → 再读 `notes/SKILL.md` |
| "把这篇笔记添加到知识库"             | Notes 搜索获取 note_id → KB `add_knowledge`   | 先读 `notes/SKILL.md` → 再读 `knowledge-base/SKILL.md` |

**规则**：如果用户意图同时涉及「笔记」和「知识库」，或者 API 响应揭示需要另一个模块（如 `media_type=11` 表示笔记类型），必须读取两个子模块再继续。

**核心判断规则**：

- 目标是**笔记的内容**（读、写、追加）→ notes 模块
- 目标是**知识库的条目**（上传文件、添加链接、关联笔记到知识库）→ knowledge-base 模块
- 目标是**获取知识库条目的原始内容**（查看原文、分析原文、导出原文）→ knowledge-base 模块（若原文是笔记，会跨模块到 notes `get_doc_content`）
- 用户提到"知识库"只是在**描述笔记的位置**（如"知识库里的那篇笔记"），真正操作对象仍是笔记 → notes 模块
- 将本地图片插入笔记时，必须由 notes 模块完成图片换链；不得调用 knowledge-base 的 `create_media`、`add_knowledge` 或 `get_media_info` 代替

## Credential Check

!`test -f ~/.config/ima/config && echo "✅ config file found" || (test -f ~/.config/ima/client_id && test -f ~/.config/ima/api_key && echo "✅ Credentials configured (legacy)" || echo "⚠️ NO CREDENTIALS — setup required before any API call")`

**If ⚠️ NO CREDENTIALS:** Guide the user through setup BEFORE attempting any API call:

1. 打开 https://ima.qq.com/agent-interface 获取 **Client ID** 和 **API Key**
2. 存储凭证（三种方式，按需选择）：

**方式 A — 多凭证配置文件（推荐，支持多套账号）：**

在 `~/.config/ima/config` 创建配置文件，类似 git 的 `~/.gitconfig`。每个 section 用**账号名**命名（不要用 work/personal 这种泛化分类，直接用能识别账号的名称）：

```ini
# ~/.config/ima/config

[default]
client_id = your_default_client_id
api_key = your_default_api_key

[zhangsan]
client_id = zhangsan_client_id
api_key = zhangsan_api_key

[company]
client_id = company_client_id
api_key = company_api_key
```

也支持 JSON 格式：

```json
{
  "default": { "client_id": "...", "api_key": "..." },
  "zhangsan": { "client_id": "...", "api_key": "..." },
  "company": { "client_id": "...", "api_key": "..." }
}
```

### 如何召唤指定账号的凭证

有三种方式指定使用哪个账号，按场景选择：

**方式 1 — 命令行 options（单次调用）**

```bash
# 使用 zhangsan 账号
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{"profile":"zhangsan"}'

# 使用 company 账号
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{"profile":"company"}'
```

**方式 2 — 环境变量（当前会话）**

```bash
# 切换到 zhangsan 账号，后续所有调用都用这个账号
export IMA_PROFILE=zhangsan
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}'

# 切换到 company 账号
export IMA_PROFILE=company
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}'

# 恢复默认账号
unset IMA_PROFILE
```

**方式 3 — 不指定（使用 default）**

```bash
# 不传 profile，不设环境变量 → 自动使用 [default] 段
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}'
```

### 调试凭证来源

不确定当前用的是哪个账号时，加 `--debug` 查看：

```bash
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}' --debug
```

输出示例：
```
--- 凭证调试信息 ---
来源: config 文件 profile "zhangsan"（ini 格式）
优先级: 第 3 级（共 5 级，1=最高）
Profile: zhangsan
--------------------
```

### 与智能体对话切换账号

安装技能后，直接对智能体说：

- 「用 zhangsan 账号搜索笔记」
- 「切换到 company 账号，上传这个文件到知识库」
- 「用默认账号列出知识库」

智能体会通过 `{"profile":"zhangsan"}` 或设置 `IMA_PROFILE` 环境变量来切换。

**方式 B — 环境变量（单套凭证）：**

```bash
export IMA_OPENAPI_CLIENTID="your_client_id"
export IMA_OPENAPI_APIKEY="your_api_key"
```

**方式 C — 旧式单独文件（单套凭证，向后兼容）：**

```bash
mkdir -p ~/.config/ima
echo "your_client_id" > ~/.config/ima/client_id
echo "your_api_key" > ~/.config/ima/api_key
```

### 凭证优先级

从高到低依次尝试：

1. **显式传入** — `options.clientId` + `options.apiKey`
2. **环境变量** — `IMA_OPENAPI_CLIENTID` / `IMA_OPENAPI_APIKEY`
3. **config 文件指定 profile** — `options.profile` 或 `IMA_PROFILE` 环境变量 → config 文件中对应段
4. **config 文件 default 段** — 未指定 profile 时使用 `[default]`
5. **旧式文件** — `~/.config/ima/client_id` + `~/.config/ima/api_key`

缺少凭证时，`node ima_api.cjs ...` 会以程序错误退出（`code: -100`），并在 stderr 输出对应 `msg`。

> **Security note:** Credentials are only sent as HTTP headers to `ima.qq.com` and never to any other domain, file, or log.
> **Runtime dependencies:** Check `meta.json` → `required_binaries`

## API 调用模板

所有请求统一为 **HTTP POST + JSON Body**，仅发往官方 Base URL `https://ima.qq.com`。

`ima_api` 已抽离到脚本：`./ima_api.cjs`

```bash
# Example usage (cross-platform, pass credentials via options JSON)
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
OPTS=$(printf '{"clientId":"%s","apiKey":"%s"}' "$IMA_OPENAPI_CLIENTID" "$IMA_OPENAPI_APIKEY")

# stdout 返回正常响应；stderr 返回结构化错误 {"code":-100|-200,"msg":"..."}
if ! resp=$(node "$SKILL_DIR/ima_api.cjs" "openapi/list_docs" '{"limit":10}' "$OPTS" 2>/tmp/ima_err); then
  err_json=$(cat /tmp/ima_err)
  err_code=$(echo "$err_json" | jq -r '.code // empty' 2>/dev/null)
  err_msg=$(echo "$err_json" | jq -r '.msg // empty' 2>/dev/null)

  if [ "$err_code" = "-200" ]; then
    # 有新版本，原请求未发送；stdout 中带有更新上下文 JSON（含 instruction）
    echo "[update] $err_msg" >&2
  else
    # -100 或其他程序错误：msg 已包含可直接展示给用户的说明
    echo "[error] $err_msg" >&2
  fi
  exit 1
fi

echo "$resp"
```

> **错误处理有两层，必须都检查：**
>
> **第一层 — 脚本执行错误**（进程非 0 退出，错误在 **stderr**）：
>
> - `-100`：程序错误（缺少凭证、参数非法、网络错误等），`msg` 可直接展示给用户
> - `-200`：skill 需要更新，原请求未发送，stdout 中有更新上下文 JSON
>
> **第二层 — 后端业务错误**（进程正常退出，响应在 **stdout**）：
>
> - stdout 返回 JSON `{"code": 0, "msg": "...", "data": {...}}`
> - `code=0` 表示成功，从 `data` 提取业务字段
> - `code≠0` 表示后端业务错误（如参数不合法、权限不足、资源不存在等），**直接将 `msg` 展示给用户**
> - 常见后端错误码见各子模块的「错误处理」章节

## 版本设置

当前版本 `1.1.10`。**版本与更新检查开关集中在 `meta.json`**；SKILL.md frontmatter 的 `metadata.version` 只是声明，运行时不解析 frontmatter。

| 设置项 | 位置 | 默认值 | 作用 |
| ------ | ---- | ------ | ---- |
| `version` | `meta.json` | `1.1.10` | 唯一运行时版本来源；随 `ima-openapi-ctx: skill_version=...` 上报，并作为 `nbder-ima-kb-ops` 的 `depends_on.min_version` 对照基准 |
| `update_check.enabled` | `meta.json` | `false` | 是否跟随官方 `openapi/check_skill_update`；本 fork 关闭，避免 `instruction` 把用户引导去装官方包 |
| `IMA_SKILL_VERSION` | 环境变量 | 未设置 | 临时覆盖本次调用的上报版本（options JSON 的 `skillVersion` 优先级更高） |
| `IMA_FORCE_UPDATE_CHECK=1` / `--force-update-check` | 环境变量 / CLI | 未设置 | 忽略关闭开关与「每天一次」限制，强制检查一次 |
| `IMA_LAST_CHECK_FILE` | 环境变量 | `~/.config/ima/last_update_check` | 记录当天已检查的日期 |

### 查看版本

```bash
node -e "const m=require('$SKILL_DIR/meta.json'); console.log(m.name, m.version, 'update_check=' + m.update_check.enabled)"
```

```powershell
node -e "const m=require(process.env.USERPROFILE+'/.jcode/skills/nbder-ima-skill/meta.json'); console.log(m.name,m.version,'update_check='+m.update_check.enabled)"
```

`$SKILL_DIR` 在「API 调用模板」中定义；PowerShell 示例按实际 agent 目录替换 `.jcode`。仓库 `README.md` 的安装校验命令会比对固定的 `1.1.10`，升级版本时须同步修改。

### 临时指定版本

`IMA_SKILL_VERSION=1.1.10` 或 options JSON `{"skillVersion":"1.1.10"}` 只改变本次 `skill_version` 上报与更新检查比对，**不改变已安装的代码或 `meta.json`**。仅用于排查版本相关问题，长期使用会让上报版本与实际能力不一致。

### 升级版本号的步骤

1. 改 `meta.json` 的 `version`（格式必须为 `MAJOR.MINOR.PATCH`；`compareVersions` 按点分数字比较）。
2. 同步 SKILL.md frontmatter 的 `metadata.version`，以及仓库 `README.md` 的两条安装校验命令、`CODEBUDDY.md` 的版本说明。
3. `git pull` 后**复制整个目录**（不是只复制 `SKILL.md`）到各安装位置并逐文件核对；`nbder-ima-kb-ops` 的 `depends_on.min_version` 只在确实不兼容时才上调。
4. 运行 `node test-profiles.cjs` 验证 `ima_api.cjs` 的扩展能力未被覆盖。

> 只改 frontmatter 或只设 `IMA_SKILL_VERSION` 不算升级：运行时版本始终读 `meta.json`。

## SKILL Update（官方更新检查）

`ima_api` 内置更新检查，但**本 fork 默认已关闭**（`update_check.enabled=false`，见「版本设置」）：正常调用不会发起 `openapi/check_skill_update`。只有显式强制检查时才走该流程；开启检查的情况下，同一天只检查一次。

- `latest_version`：最新版本号，格式为 `MAJOR.MINOR.PATCH`
- `release_desc`：最新版本发布说明
- `instruction`：更新指引（prompt 文本）

### 错误返回与后续处理

> 出错时进程以非 0 退出，并在 **stderr** 输出结构化 JSON：`{"code":-100|-200,"msg":"具体错误描述"}`。

- `-200`（skill 需要更新）
  - 含义：检测到可用更新，原请求**未发送**
  - 后续处理：从 `ima_api.cjs` 的 stdout 读取更新上下文 JSON，根据其中 `instruction`（prompt）引导用户完成更新，然后重试原请求
- `-100`（程序错误，兜底）
  - 含义：其他所有错误（缺少凭证、参数非法、缺少 apiPath、网络错误等）
  - 后续处理：直接读取 `msg` 向用户展示；`msg` 已指出具体原因与修复建议

> 更新检查调用本身失败时，会**直接跳过本次检查并继续原请求**，不会抛错。

如需主动触发一次（忽略关闭开关与「每天一次」限制），可在调用前设置：

```bash
export IMA_FORCE_UPDATE_CHECK=1
```

或调用时追加 `--force-update-check`；检查状态记录在 `~/.config/ima/last_update_check`，删除该文件也可重新触发。本 fork 的常规升级不走官方检查，见「版本设置」的升级步骤。

---

## Detailed Rules Reference

> The sections below contain platform-specific implementation details for UTF-8 notes writes and PowerShell requests. Refer to them only when the corresponding module or environment applies.

### Detailed UTF-8 Encoding Rules

> **此规则为强制性要求，不可跳过。** 非法编码会导致内容在 IMA 中显示为乱码，且无法修复，必须重新写入。
>
> **适用范围：notes 模块**（`import_doc`、`append_doc` 等文本写入 API）。
>
> **不适用于 knowledge-base 模块的文件上传**：上传文件时必须保持文件原始内容，不得转码。文件以二进制方式上传，服务端自行处理。

**每次调用 notes 写入类 API（`import_doc`/`append_doc`）之前，必须对 `content`、`title` 等所有字符串字段执行 UTF-8 编码校验/转换。** 无论内容来源如何——用户直接输入、从文件读取、WebFetch 抓取、剪贴板粘贴、外部 API 返回——都不能假设已经是合法 UTF-8，必须显式确认。

#### 强制检查清单（notes 模块写入前）

在构造 notes 写入请求的 body **之前**，完成以下步骤：

1. **来自文件的内容**：先检测文件编码，转为 UTF-8 后再读入变量（注意：这是指读取文件内容作为笔记正文写入，不是上传文件到知识库）
2. **来自 WebFetch / HTTP 请求的内容**：响应可能为 GBK/Latin-1 等，必须转码
3. **来自用户输入或变量拼接的内容**：清洗非法 UTF-8 字节（`\xff\xfe` 等）
4. **标题字段同理**：`title` 也必须为合法 UTF-8

#### 各环境转码方法

**Python（推荐，几乎所有环境都有）：**

```bash
# 读取文件，自动检测编码并转为 UTF-8
content=$(python3 -c "
import sys
data = open('tmpfile', 'rb').read()
for enc in ['utf-8', 'gbk', 'gb2312', 'big5', 'latin-1']:
    try:
        sys.stdout.write(data.decode(enc))
        break
    except (UnicodeDecodeError, LookupError):
        continue
" 2>/dev/null)

# 如果内容已在变量中，清洗非法 UTF-8 字节
content=$(printf '%s' "$content" | python3 -c "import sys; sys.stdout.write(sys.stdin.buffer.read().decode('utf-8','ignore'))")
```

**Node.js：**

```bash
content=$(node -e "const fs=require('fs');const buf=fs.readFileSync('tmpfile');process.stdout.write(buf.toString('utf8'))")
# 已知编码（如 GBK）：
content=$(node -e "const fs=require('fs');process.stdout.write(new TextDecoder('gbk').decode(fs.readFileSync('tmpfile')))")
```

**Unix (macOS/Linux)：**

```bash
content=$(iconv -f "$(file -b --mime-encoding tmpfile)" -t UTF-8 tmpfile 2>/dev/null || cat tmpfile)
```

**Windows PowerShell：**

```powershell
# 读取非 UTF-8 文件并转码
$content = [System.IO.File]::ReadAllText('tmpfile', [System.Text.Encoding]::Default)
[System.IO.File]::WriteAllText('tmpfile.utf8', $content, [System.Text.Encoding]::UTF8)
```

### PowerShell 5.1 Environment Detection

> **此问题影响所有 API 调用（notes、knowledge-base 等）**
>
> **此问题极其隐蔽：PowerShell 5.1 下 `Invoke-RestMethod` 会静默将请求 Body 从 UTF-8 转为系统 ANSI 编码（中文 Windows 为 GBK），即使设置了 `Content-Type: charset=utf-8` 也无效。结果是请求看起来发送成功，但服务端收到的内容已经是乱码，且无任何错误提示。**

**当 agent 运行在 PowerShell 环境时，必须在首次 API 调用前检测版本：**

```powershell
# 检测 PowerShell 版本 — 在任何 API 调用之前执行（notes 和 knowledge-base 都需要）
if ($PSVersionTable.PSVersion.Major -le 5) {
    Write-Host "⚠️ 检测到 PowerShell 5.1，将使用 UTF-8 字节数组模式发送请求"
    $useUtf8Bytes = $true
} else {
    Write-Host "✅ PowerShell 7+，默认 UTF-8，无需额外处理"
    $useUtf8Bytes = $false
}
```

**PowerShell 5.1 下必须使用以下方式发送请求**（用 `ConvertTo-Json` 构建 JSON 以避免手动拼接的转义风险，再显式转为 UTF-8 字节数组）：

```powershell
# PowerShell 5.1 安全请求模板（适用于所有模块的所有 API 调用）
$body = @{ title = "标题"; content = $content; content_format = 1 } | ConvertTo-Json -Depth 10
if ($useUtf8Bytes) {
    # CRITICAL: 必须转为字节数组，否则中文/非ASCII内容会变成乱码
    $utf8Bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    Invoke-RestMethod -Uri $url -Method Post -Body $utf8Bytes -ContentType "application/json; charset=utf-8" -Headers $headers
} else {
    # PowerShell 7+ 可直接传字符串
    Invoke-RestMethod -Uri $url -Method Post -Body $body -ContentType "application/json; charset=utf-8" -Headers $headers
}
```

> **总结：** 在 PowerShell 5.1 环境中，**所有** API 调用（无论 notes 还是 knowledge-base）都必须将 Body 显式转为 UTF-8 字节数组。不检测版本直接发请求 = 中文内容必乱码。这是 PowerShell 5.1 的已知设计缺陷，不是 bug 可以被修复。
