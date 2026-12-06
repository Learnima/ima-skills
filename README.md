# ima-skills

> `nbder-ima-skill`：基于腾讯官方 `ima-skills` 二次开发的 IMA OpenAPI 技能，搜索、读取、创建笔记，上传文件到知识库。**可单独安装，客户端无需再装官方包。**

**支持能力**：

- 笔记 — 搜索、读取、创建、追加内容
- 知识库 — 上传文件、收藏网页、搜索浏览内容、按标签筛选
- 知识库管理 — 给文件打标签、标签的查看/重命名/删除（已实测）；创建知识库或文件夹、重命名、置顶、移动文件、修改权限（仅文档，未实测）

**版本**：`nbder-ima-skill` 1.1.10（基于官方 1.1.10 的二次开发，接口与凭证兼容；2026-12-04 并入官方 1.1.10 文档之外的 15 个扩展接口，版本号仍跟随上游）

## 仓库内技能

| 技能 | 作用 | 依赖 |
| --- | --- | --- |
| [`skills/nbder-ima-skill`](skills/nbder-ima-skill) | IMA OpenAPI 基础能力：笔记读写、知识库上传/搜索/浏览、标签管理、知识库与权限管理；基于官方二次开发，可独立安装 | Node.js 18+ |
| [`skills/nbder-ima-kb-ops`](skills/nbder-ima-kb-ops) | 知识库巡检（只读）、知识号运营摘要（只读）、笔记挂库、知识库盘点与补强（网页补源 + 回读验证） | `nbder-ima-skill`；巡检 publisher 时需 `nbder-ima-publisher` |
| [`skills/nbder-ima-publisher`](skills/nbder-ima-publisher) | 知识号自动运营：选题 → AI 生成 → 定时发布 | `nbder-ima-skill`（openapi 模式） |
| [`skills/nbder-skill-creator`](skills/nbder-skill-creator) | 创建/评估/优化 skill 的工具链 | Python 3 + PyYAML |

### nbder-ima-kb-ops 快速使用

```powershell
Copy-Item -Recurse -Force "ima-skills/skills/nbder-ima-kb-ops" "$HOME/.jcode/skills/nbder-ima-kb-ops"
cd $HOME/.jcode/skills/nbder-ima-kb-ops

node scripts/audit.cjs --publisher --recurse        # 巡检 publisher 选题池里的知识库（只读）
node scripts/summary.cjs                            # 近 7 天运营摘要 + 建议动作（只读）
node scripts/note-to-kb.cjs --file draft.md --kb-name "知识号名" --dry-run   # 先 dry-run，再去掉 --dry-run 写入
node scripts/import-urls.cjs --kb-name "知识号名" --folder "文件夹名" --file urls.txt --dry-run   # 网页补源：urls.txt 每行 "URL | 特征句"
```

> 盘点知识库、补权威来源并确认入库的完整流程（先盘点、再写入、回读验证）见 [`skills/nbder-ima-kb-ops/references/enrich.md`](skills/nbder-ima-kb-ops/references/enrich.md)。`import_urls` 返回 `ret_code=0` 只代表请求被受理，`import-urls.cjs` 会继续用 `search_knowledge` 确认正文已索引，全部确认才以退出码 0 结束。

> 2026-12 起 IMA OpenAPI 的知识库 ID 形如 `ima_kb_XXXXXXXX`，旧 ID 返回 `220004`。`summary.cjs` 会把失效的 kbId 自动解析成新 ID 并排在建议动作第一条。规则、输出与实测注意事项见 [`skills/nbder-ima-kb-ops/SKILL.md`](skills/nbder-ima-kb-ops/SKILL.md)。

---

## 快速开始

### 1. 获取凭证

打开 [IMA Agent Interface](https://ima.qq.com/agent-interface)，获取你的 **Client ID** 和 **API Key**。

### 2. 卸载官方 skill（务必先做）

官方 `ima-skills` 与本技能**触发词完全相同**。两者同时安装时，智能体可能命中官方那份，用到过时的接口说明（不知道 `ima_kb_` 新 ID 格式、`220004`、`media_type=99` 文件夹等），表现为"明明装了新版还是报错"。所以安装前先把官方的 `ima-skill` 目录移走。

```powershell
# 1) 找出已安装的官方 ima-skill（常见智能体目录）
foreach ($d in @(".jcode", ".claude", ".trae-cn", ".codex", ".config\opencode")) {
  $p = Join-Path $HOME "$d\skills\ima-skill"
  if (Test-Path $p) { "found: $p" }
}

# 2) 移到 skills 目录之外（不要直接删，便于回退；留在 skills 目录里仍会被加载）
$stamp = Get-Date -Format yyyyMMdd
Move-Item "$HOME\.jcode\skills\ima-skill" "$HOME\ima-skill.removed-$stamp" -ErrorAction SilentlyContinue
```

> 通过 clawhub 等包管理器安装的官方 skill，也可直接用其卸载命令；卸载后重新执行第 1 步，确认没有任何输出再继续。

### 3. 安装技能

```powershell
git clone https://github.com/Learnima/ima-skills.git
Copy-Item -Recurse -Force "ima-skills/skills/nbder-ima-skill" "$HOME/.jcode/skills/nbder-ima-skill"
```

> 只需安装本技能，不必再安装腾讯官方的 `ima-skills`。如果你用的不是 Jcode，把 `$HOME/.jcode/skills` 换成你智能体的 Skills 目录即可。旧的 `ima-skill` 目录名只在定位器里作为过渡回退保留，**不是**让它和新技能共存。

### 4. 配置凭证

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

### 5. 验证安装

```powershell
node -e "const m=require(process.env.USERPROFILE+'/.jcode/skills/nbder-ima-skill/meta.json'); if(m.version!=='1.1.10') process.exit(1); console.log(m.name,m.version)"
```

预期输出：`nbder-ima-skill 1.1.10`。`meta.json` 的 `update_check.enabled=false`，本技能不跟随官方版本更新检查，避免把你引导回官方包；更新走下面的 git pull 流程。

---

## macOS / Linux 安装

```bash
# 先卸载官方 skill（移到 skills 目录之外；原因见上文 Windows 步骤 2）
for d in .jcode .claude .trae-cn .codex .config/opencode; do
  [ -d "$HOME/$d/skills/ima-skill" ] && mv "$HOME/$d/skills/ima-skill" "$HOME/ima-skill.removed-$(date +%Y%m%d)"
done

git clone https://github.com/Learnima/ima-skills.git
mkdir -p ~/.jcode/skills
cp -R ima-skills/skills/nbder-ima-skill ~/.jcode/skills/nbder-ima-skill
```

配置凭证：

```bash
mkdir -p ~/.config/ima
echo "your_client_id" > ~/.config/ima/client_id
echo "your_api_key" > ~/.config/ima/api_key
```

验证：

```bash
node -e "const m=require(process.env.HOME+'/.jcode/skills/nbder-ima-skill/meta.json'); if(m.version!=='1.1.10') process.exit(1); console.log(m.name,m.version)"
```

---

## 安装后的目录结构

```
nbder-ima-skill/
├── SKILL.md              # 技能定义（name: nbder-ima-skill）
├── ima_api.cjs           # API 调用脚本（多 profile、凭证解析；官方更新检查已关闭）
├── meta.json             # 版本元数据（name / version / update_check）
├── notes/                # 笔记模块
└── knowledge-base/       # 知识库模块
```

> 必须复制整个 `nbder-ima-skill` 目录，不要只复制 `SKILL.md`。子目录和脚本是技能正常运行的必需文件。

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
Remove-Item -Recurse -Force "$HOME/.jcode/skills/nbder-ima-skill" -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force "skills/nbder-ima-skill" "$HOME/.jcode/skills/nbder-ima-skill"
```

`nbder-ima-kb-ops` 同理（复制整个 `skills/nbder-ima-kb-ops` 目录，`lib/` 是运行必需的）。

---

## 安全说明

- 凭证仅以 HTTP 头形式发往 `ima.qq.com`，不会发送到其他域名、文件或日志
- 请勿将真实凭证提交到 Git 仓库
- 运行时依赖见 `meta.json` → `required_binaries`

---

## 更多信息

- 技能规则与 API 能力详见 [`skills/nbder-ima-skill/SKILL.md`](skills/nbder-ima-skill/SKILL.md)
- 知识库巡检 / 运营摘要 / 笔记挂库 / 盘点与补强详见 [`skills/nbder-ima-kb-ops/SKILL.md`](skills/nbder-ima-kb-ops/SKILL.md)
- 环境要求：Git + Node.js 18+
