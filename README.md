# ima-skills

本仓库收录 IMA OpenAPI Skills。目前包含 `ima-skill` **1.1.9**，支持 IMA 笔记与知识库管理。

## 功能

- 搜索、读取、创建笔记，以及向已有笔记追加内容。
- 上传文件、收藏网页到 IMA 知识库。
- 搜索和浏览知识库内容。

## 安装 ima-skill 1.1.9

### 环境要求

- Git
- Node.js 18 或更高版本
- 支持加载 `SKILL.md` 格式 Skill 的智能体

检查 Node.js 版本：

```bash
node --version
```

### macOS / Linux

克隆仓库，并将 `skills/ima-skill` 完整复制到智能体的 Skills 目录。以下以 Jcode 的默认目录 `~/.jcode/skills` 为例：

```bash
git clone git@github.learnima:Learnima/ima-skills.git
mkdir -p ~/.jcode/skills
cp -R ima-skills/skills/ima-skill ~/.jcode/skills/ima-skill
```

### Windows PowerShell

```powershell
git clone git@github.learnima:Learnima/ima-skills.git
New-Item -ItemType Directory -Force "$HOME/.jcode/skills" | Out-Null
Copy-Item -Recurse -Force "ima-skills/skills/ima-skill" "$HOME/.jcode/skills/ima-skill"
```

如果你的智能体使用其他 Skills 目录，请将上面命令中的 `~/.jcode/skills` 或 `$HOME/.jcode/skills` 替换为实际目录。

> 必须复制整个 `ima-skill` 目录，不要只复制顶层 `SKILL.md`。子目录和脚本也是 Skill 正常运行所必需的。

## 验证安装

安装后的目录应至少包含：

```text
ima-skill/
├── SKILL.md
├── ima_api.cjs
├── meta.json
├── notes/
└── knowledge-base/
```

macOS / Linux 下确认版本为 `1.1.9`：

```bash
node -e "const m=require(process.env.HOME+'/.jcode/skills/ima-skill/meta.json'); if(m.version!=='1.1.9') process.exit(1); console.log('ima-skill',m.version)"
```

Windows PowerShell 下确认版本：

```powershell
node -e "const m=require(process.env.USERPROFILE+'/.jcode/skills/ima-skill/meta.json'); if(m.version!=='1.1.9') process.exit(1); console.log('ima-skill',m.version)"
```

成功时将输出：

```text
ima-skill 1.1.9
```

安装完成后，请重启智能体或重新加载 Skills。

## 配置 IMA 凭证

1. 打开 [IMA Agent Interface](https://ima.qq.com/agent-interface)。
2. 获取 **Client ID** 和 **API Key**。
3. 使用配置文件或环境变量保存凭证。

### 方式一：配置文件（推荐）

macOS / Linux：

```bash
mkdir -p ~/.config/ima
printf '%s\n' 'your_client_id' > ~/.config/ima/client_id
printf '%s\n' 'your_api_key' > ~/.config/ima/api_key
```

Windows PowerShell：

```powershell
New-Item -ItemType Directory -Force "$HOME/.config/ima" | Out-Null
Set-Content -NoNewline "$HOME/.config/ima/client_id" "your_client_id"
Set-Content -NoNewline "$HOME/.config/ima/api_key" "your_api_key"
```

### 方式二：环境变量

macOS / Linux：

```bash
export IMA_OPENAPI_CLIENTID="your_client_id"
export IMA_OPENAPI_APIKEY="your_api_key"
```

Windows PowerShell（当前会话）：

```powershell
$env:IMA_OPENAPI_CLIENTID = "your_client_id"
$env:IMA_OPENAPI_APIKEY = "your_api_key"
```

凭证仅用于访问官方 IMA API `ima.qq.com`。请勿将真实凭证提交到 Git 仓库，也不要写入文档或公开日志。

## 更新

重新拉取仓库，并覆盖本地 Skill 目录：

```bash
cd ima-skills
git pull
rm -rf ~/.jcode/skills/ima-skill
cp -R skills/ima-skill ~/.jcode/skills/ima-skill
```

Windows PowerShell：

```powershell
Set-Location ima-skills
git pull
Remove-Item -Recurse -Force "$HOME/.jcode/skills/ima-skill" -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force "skills/ima-skill" "$HOME/.jcode/skills/ima-skill"
```

更多操作规则、API 能力、文件上传限制和编码要求，请阅读 [`skills/ima-skill/SKILL.md`](skills/ima-skill/SKILL.md)。
