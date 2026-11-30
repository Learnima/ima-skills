# ima-skills

> IMA 官方 OpenAPI 技能：搜索、读取、创建笔记，上传文件到知识库。帮你随时记录、随时调用，构建你的第二大脑。

**支持能力**：

- 笔记 — 搜索、读取、创建、追加内容
- 知识库 — 上传文件、收藏网页、搜索浏览内容

**版本**：`ima-skill` 1.1.10

---

## 快速开始

### 1. 获取凭证

打开 [IMA Agent Interface](https://ima.qq.com/agent-interface)，获取你的 **Client ID** 和 **API Key**。

### 2. 安装技能

```powershell
git clone https://github.com/Learnima/ima-skills.git
Copy-Item -Recurse -Force "ima-skills/skills/ima-skill" "$HOME/.jcode/skills/ima-skill"
```

> 如果你用的不是 Jcode，把 `$HOME/.jcode/skills` 换成你智能体的 Skills 目录即可。

### 3. 配置凭证

支持三种方式，按需选择。

#### 方式 A：多凭证配置文件（推荐，支持多套账号）

在 `~/.config/ima/config` 创建配置文件，类似 git 的 `~/.gitconfig`。每个 section 用**账号名**命名：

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

默认使用 `[default]` 段。切换账号时通过 `IMA_PROFILE` 环境变量指定：

```powershell
$env:IMA_PROFILE = "zhangsan"   # 切换到 zhangsan 账号
```

也可以在单次调用时通过 options 指定：

```powershell
node ima_api.cjs "openapi/list_docs" '{"limit":10}' '{"profile":"company"}'
```

不确定当前用的是哪个账号？加 `--debug` 查看：

```powershell
node ima_api.cjs "openapi/list_docs" '{}' '{}' --debug
```

#### 方式 B：环境变量（单套凭证）

```powershell
$env:IMA_OPENAPI_CLIENTID = "your_client_id"
$env:IMA_OPENAPI_APIKEY = "your_api_key"
```

#### 方式 C：旧式单独文件（单套凭证）

```powershell
New-Item -ItemType Directory -Force "$HOME/.config/ima" | Out-Null
Set-Content -NoNewline "$HOME/.config/ima/client_id" "your_client_id"
Set-Content -NoNewline "$HOME/.config/ima/api_key" "your_api_key"
```

> 凭证优先级：显式传入 > 环境变量 > config 文件指定 profile > config 文件 default 段 > 旧式文件

### 4. 验证安装

```powershell
node -e "const m=require(process.env.USERPROFILE+'/.jcode/skills/ima-skill/meta.json'); if(m.version!=='1.1.10') process.exit(1); console.log('ima-skill',m.version)"
```

预期输出：`ima-skill 1.1.10`

---

## macOS / Linux 安装

```bash
git clone https://github.com/Learnima/ima-skills.git
mkdir -p ~/.jcode/skills
cp -R ima-skills/skills/ima-skill ~/.jcode/skills/ima-skill
```

配置凭证：

```bash
mkdir -p ~/.config/ima
echo "your_client_id" > ~/.config/ima/client_id
echo "your_api_key" > ~/.config/ima/api_key
```

验证：

```bash
node -e "const m=require(process.env.HOME+'/.jcode/skills/ima-skill/meta.json'); if(m.version!=='1.1.10') process.exit(1); console.log('ima-skill',m.version)"
```

---

## 安装后的目录结构

```
ima-skill/
├── SKILL.md              # 技能定义
├── ima_api.cjs           # API 调用脚本
├── meta.json             # 版本元数据
├── notes/                # 笔记模块
└── knowledge-base/       # 知识库模块
```

> 必须复制整个 `ima-skill` 目录，不要只复制 `SKILL.md`。子目录和脚本是技能正常运行的必需文件。

---

## 使用示例

安装并配置凭证后，直接对智能体说：

- 「帮我搜索关于项目计划的笔记」
- 「把这段内容追加到我的工作笔记」
- 「上传这个 PDF 到我的知识库」
- 「收藏这个网页到知识库」

智能体会自动调用对应模块完成操作。

---

## 更新

```powershell
Set-Location ima-skills
git pull
Remove-Item -Recurse -Force "$HOME/.jcode/skills/ima-skill" -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force "skills/ima-skill" "$HOME/.jcode/skills/ima-skill"
```

---

## 安全说明

- 凭证仅以 HTTP 头形式发往 `ima.qq.com`，不会发送到其他域名、文件或日志
- 请勿将真实凭证提交到 Git 仓库
- 运行时依赖见 `meta.json` → `required_binaries`

---

## 更多信息

- 技能规则与 API 能力详见 [`skills/ima-skill/SKILL.md`](skills/ima-skill/SKILL.md)
- 环境要求：Git + Node.js 18+
