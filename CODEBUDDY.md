# CODEBUDDY.md

This file provides guidance to CodeBuddy Code when working with code in this repository.

## What this repo is

A collection of installable agent **Skills**, not an application. There is no `package.json`, no build step, no linter, no test framework, and no dependencies to install. Code is standalone `.cjs` (Node) and `.py` (Python) scripts run directly with `node` / `python`.

- Runtime requirement: Node.js >= 18 (uses built-in `fetch`), declared in `skills/nbder-ima-skill/meta.json` → `required_binaries`.
- `skills/nbder-skill-creator` additionally needs Python 3 + PyYAML (`quick_validate.py`); `run_eval.py` / `run_loop.py` invoke the `claude` CLI as a subprocess.
- `skills/nbder-ima-kb-ops` has no deps of its own: it `require()`s `nbder-ima-skill`'s `ima_api.cjs` at runtime (see Cross-skill coupling).
- Skills are **installed by copying the entire directory** into an agent's skills dir (`~/.jcode/skills/`, `~/.claude/skills/`, etc.). Copy all of `nbder-ima-skill/`, never just `SKILL.md` — the submodules and scripts are required at runtime (README.md). Clients install only `nbder-ima-skill`; the official Tencent `ima-skills` package is not required and **must be uninstalled first** (moved out of the skills dir) — identical trigger phrases mean the agent may pick the stale official copy. README step 2 documents this; keep that step and the SKILL.md warning in sync.

## Layout

```
skills/nbder-ima-skill/                  # main product: IMA OpenAPI skill (notes + knowledge-base); fork of Tencent official ima-skills
  SKILL.md                        # root skill: routing table, mandatory rules, credential setup, API template
  ima_api.cjs                     # single API gateway (CLI + require-able module)
  meta.json                       # version + required_binaries (runtime version source of truth)
  notes/                          # SKILL.md, references/api.md, scripts/ (note-images.cjs)
  knowledge-base/                 # SKILL.md, references/api.md (+ tag.md / manage.md / permission.md: extension APIs merged from ima-knowledge on 2026-12-04), scripts/ (preflight, COS upload, count)
skills/nbder-ima-publisher/       # automated "knowledge account" publisher (v2.x), separate skill
  SKILL.md, README.md, CHANGELOG.md, config.json.example
  scripts/                        # publish.cjs, scheduler.cjs, count-kb.cjs, test-*.cjs, enable.sh
  lib/                            # ima-sdk.cjs, ima-logger.cjs, ima-credentials.cjs (preflight credential resolution via ima_api.cjs)
  publisher/                      # topics.json, publisher-state.json, articles/, logs/
  references/                     # workflow-review, kb-configuration, troubleshooting, error-codes
skills/nbder-skill-creator/       # vendored skill-creator (eval/benchmark/description optimizer)
  SKILL.md, agents/, references/schemas.md, scripts/*.py, eval-viewer/
skills/nbder-ima-kb-ops/                 # knowledge-base ops toolbox built on nbder-ima-skill (audit / summary / note-to-kb / import-urls + enrich SOP)
  SKILL.md, meta.json              # version + required_binaries + depends_on (nbder-ima-skill, legacy_fallback: ima-skill, optional publisher)
  references/enrich.md             # inventory-and-enrich procedure merged from the agent-created skill ima-kb-audit-and-enrich (verification ladder, failing sources, search + citation discipline, report structure)
  lib/                             # ima-client.cjs (locate ima_api.cjs, callIma w/ -200 & rate-limit retry, cursor paginate, shape normalization)
                                   # cli.cjs (parseArgs, saveReport, UTC dates, exitCode-safe fail), rules.cjs (audit rule engine, pure)
                                   # ops-summary.cjs (publisher topics/state parsing + summary computation, pure), note-content.cjs (UTF-8 strict, H1 normalization)
                                   # url-import.cjs (URL entry parsing, ≤10-per-call batching, import_urls result normalization, post-write verification, pure + ctx-injected)
  scripts/                         # audit.cjs (read-only), summary.cjs (read-only), note-to-kb.cjs (writer), import-urls.cjs (writer + --reverify read-only), test-kb-ops.cjs (offline suite)
test-profiles.cjs                 # root-level integration test for credential profiles
README.md                         # install + credential setup + usage examples
```

## Commands

### Core API entry point

```bash
node skills/nbder-ima-skill/ima_api.cjs "<apiPath>" '<bodyJSON>' '<optionsJSON>' [--debug] [--force-update-check]

# example
node skills/nbder-ima-skill/ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}' --debug
node skills/nbder-ima-skill/ima_api.cjs "openapi/wiki/v1/search_knowledge_base" '{"query":"","cursor":"","limit":20}' '{"profile":"company"}'
```

- **stdout** = raw response text (JSON `{"code":0,"msg":"...","data":{...}}`); **stderr** = structured `{"code":-100|-200,"msg":"..."}`; non-zero exit on error.
- Two error layers must both be checked: script-level `-100` (program error: missing credentials, bad JSON, network), `-200` (skill update available — original request NOT sent, stdout carries update context with `instruction`); plus backend `code≠0` in stdout (`msg` shown to user).
- `optionsJSON` keys: `clientId`/`apiKey` (explicit), `profile`, `baseUrl`, `skillVersion`, `lastCheckFile`, `debug`, `forceCheck`/`forceUpdateCheck`. Also accepts `--debug`, `--force-update-check` as trailing args.
- `ima_api.cjs` is also `require()`-able: exports `imaApi`, `compareVersions`, `ERR_PROGRAMMATIC`, `ERR_UPDATE_AVAILABLE`.

### Tests (no runner; each file is a self-contained suite that runs all its cases)

```bash
node test-profiles.cjs                                              # 15 cases: INI/JSON config, 5-level priority, --debug output
node skills/nbder-ima-publisher/scripts/test-callImaApi.cjs        # 6 cases: execFileSync error capture, timeouts
node skills/nbder-ima-publisher/scripts/test-kb-pagination.cjs     # cursor pagination parsing
node skills/nbder-ima-publisher/scripts/test-retry-backoff.cjs     # AI retry/backoff (sleep stubbed)
node skills/nbder-ima-publisher/scripts/test-ima-credentials.cjs    # 8 cases: hasResolvableCredentials (explicit/env/loadCredentials/legacy heuristic)
node skills/nbder-ima-kb-ops/scripts/test-kb-ops.cjs                      # 55 cases: rule engine, paginate/retry (-200/110021), 220004 self-heal, summary, note-content, recursion, import_urls batching/verification/reverify
python skills/nbder-skill-creator/scripts/quick_validate.py <skill-dir>   # SKILL.md validation
```

"Run a single test": there is no per-case CLI selector — run the single test script file for that suite; to isolate one case, edit the plain `test(name, fn)` / assertion calls in that file. `test-profiles.cjs` uses fake credentials, needs no network, and temporarily backs up then restores `~/.config/ima/config`, `client_id`, `api_key`. `test-kb-ops.cjs` is offline except its last two cases, which spawn `note-to-kb.cjs --dry-run` / `import-urls.cjs --dry-run` with a stale-format kbId and expect the real API to answer `220004` (read-only, needs nbder-ima-skill credentials like any API call). The `import-urls.cjs` CLI cases run against a stub `ima_api.cjs` written to a temp dir and pointed at via `IMA_API_SCRIPT`.

### Helper scripts (nbder-ima-skill)

```bash
node skills/nbder-ima-skill/knowledge-base/scripts/preflight-check.cjs --file <path> [--content-type <mime>]  # upload gate 1; emits file_name/file_ext/file_size/media_type/content_type; validates image magic bytes
node skills/nbder-ima-skill/knowledge-base/scripts/cos-upload.cjs --file <path> --secret-id ... --secret-key ... --token ... --bucket ... --region ... --cos-key ... --content-type ... --start-time ... --expired-time ... [--timeout 300000]
node skills/nbder-ima-skill/knowledge-base/scripts/count-knowledge-bases.cjs [--profile <name>]
node skills/nbder-ima-skill/notes/scripts/note-images.cjs --note-id <id> (--file <path> | --content <text>) [--dry-run]   # 1.1.10: insert images into notes
node skills/nbder-ima-skill/notes/scripts/note-images.cjs --url <local-image-path>   # get a temporary download_url for a local image
```

### Publisher CLI (run from `skills/nbder-ima-publisher/`)

```bash
cp config.json.example config.json     # config.json is gitignored; fill publisher.ai / publisher.openapi
node scripts/publish.cjs --dry-run | --status | --list-kb | --kb <kbId> --index <N> | --reset | --verbose | --config <path>
node scripts/scheduler.cjs [--time 09:30] [--once] [--status] [--verbose]
node scripts/count-kb.cjs [--instance 020] [--ima-dir <path>] [--json] [--type 1003]   # cookie-based KB inventory
bash scripts/enable.sh                 # sandbox recovery: validates files/config/token
```

### nbder-ima-kb-ops CLI (run from `skills/nbder-ima-kb-ops/`; read-only unless noted)

```bash
node scripts/audit.cjs [--publisher | --kb <id>... | --kb-name <name>... | --all] [--recurse [--max-depth 3]] [--json] [--save <base>] [--fail-on high|medium] [--ignore-rule <rule>] [--profile <p>]
node scripts/summary.cjs [--days 7] [--stale-days 2] [--today YYYY-MM-DD] [--no-kb] [--state <p>] [--topics <p>] [--json] [--save <base>] [--profile <p>]
node scripts/note-to-kb.cjs (--file <path.md> | --content <text> | --note-id <id>) (--kb <id> | --kb-name <name>) [--title <t>] [--folder <id>] [--note-folder <id|name>] [--no-attach] [--dry-run] [--profile <p>]   # WRITES unless --dry-run
node scripts/import-urls.cjs (--kb <id> | --kb-name <name>) (--url <URL|'URL | 特征句'>... | --file <list.txt>) [--folder <name|id>] [--wait <sec>] [--interval <sec>] [--save <base>] [--dry-run] [--profile <p>]   # WRITES (import_urls) unless --dry-run
node scripts/import-urls.cjs --reverify <report.json> [--wait <sec>] [--save <base>]   # read-only re-check of entries not yet confirmed
```

stdout = report only (Markdown, or JSON with `--json`; `note-to-kb.cjs` / `import-urls.cjs` always emit JSON); progress/warnings go to stderr. `--save <base>` writes `<base>.json` + `<base>.md`. Exit codes: 0 ok, 1 error, 2 for `audit.cjs --fail-on` threshold or when `import-urls.cjs` could not confirm every URL as indexed. Errors are one stderr line `{"code":…,"msg":…}`.

### Skill-creator scripts (run from `skills/nbder-skill-creator/`)

```bash
python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
python -m scripts.run_loop --eval-set <json> --skill-path <dir> --model <model-id> --max-iterations 5 --verbose
python -m scripts.run_eval / improve_description / generate_report / package_skill
python eval-viewer/generate_review.py <workspace>/iteration-N --skill-name <name> --benchmark <benchmark.json>
```

## Architecture / big picture

### Skill loading = progressive disclosure

`SKILL.md` frontmatter (`name` + `description`) is the trigger; the body is loaded when triggered; `references/` and `scripts/` are read/executed on demand. Start with `skills/nbder-ima-skill/SKILL.md`, then follow its **模块决策表** to `notes/SKILL.md` or `knowledge-base/SKILL.md`. Cross-module intents (e.g. "把知识库里的内容记到笔记", `media_type=11`) require reading **both** submodules in the documented order. Full API shapes live in each submodule's `references/api.md`.

### `ima_api.cjs` pipeline

1. `loadCredentials()` — 5 levels, highest first: explicit `options.clientId/apiKey` → env `IMA_OPENAPI_CLIENTID`/`IMA_OPENAPI_APIKEY` (also accepts `IMA_CLIENT_ID`/`IMA_API_KEY`) → `~/.config/ima/config` named profile via `options.profile` / `IMA_PROFILE` → config `[default]` section → legacy `~/.config/ima/client_id` + `api_key`. Config file accepts INI or JSON. `-100` "未找到 IMA 凭证" if none.
2. `--debug` / `IMA_DEBUG=1` prints credential source + priority reference to stderr.
3. Skill version from `meta.json` (or `IMA_SKILL_VERSION` / options), sent as `ima-openapi-ctx: skill_version=...` header.
4. Once-per-day update check via `openapi/check_skill_update`, gated by `~/.config/ima/last_update_check`; a failed check is silently skipped and the original request proceeds; force with `IMA_FORCE_UPDATE_CHECK=1` or `--force-update-check`. A newer version raises `-200` before the original request.
5. `POST https://ima.qq.com/<apiPath>` with `ima-openapi-clientid`, `ima-openapi-apikey`, `ima-openapi-ctx` headers, JSON body; returns raw text. All requests are POST + JSON to `ima.qq.com` only; file uploads additionally reach COS `*.myqcloud.com` using short-lived scoped creds from `create_media` (never the user's key).

### Cross-skill coupling — do not move/rename `ima_api.cjs` or `meta.json` blindly

- `skills/nbder-ima-skill/knowledge-base/scripts/count-knowledge-bases.cjs` `require()`s `../../ima_api.cjs`.
- `test-profiles.cjs` resolves `skills/nbder-ima-skill/ima_api.cjs` relative to `__dirname`.
- Publisher's `callImaApi` spawns `ima_api.cjs` via `execFileSync` with a 30s timeout and env-injected credentials; default path is `~/.trae-cn/skills/nbder-ima-skill/ima_api.cjs`, configurable as `publisher.openapi.scriptPath`.
- Publisher's `publishMode`: `openapi` (calls `ima_api.cjs`), `cookie` (`lib/ima-sdk.cjs` + captured login state), `auto` (openapi then fall back to cookie).
- Publisher's `preFlightChecks` (v2.1.1) decides "are OpenAPI credentials available" with `lib/ima-credentials.cjs` → `hasResolvableCredentials()`: explicit `publisher.openapi.*` → env → `require(scriptPath).loadCredentials({})` (exported by nbder-ima-skill `ima_api.cjs`; no network) → for older ima_api.cjs builds without that export, a file-existence heuristic (`~/.config/ima/config`, legacy `client_id`+`api_key`). It used to demand explicit creds, which rejected setups where `ima_api.cjs` would have resolved them from `~/.config/ima/config` anyway. `callImaApi` still spawns `ima_api.cjs` with env-injected creds (empty strings fall through to the config file inside ima_api.cjs).
- `skills/nbder-ima-skill/ima_api.cjs` exports: `imaApi`, `compareVersions`, `loadCredentials`, `ERR_PROGRAMMATIC`, `ERR_UPDATE_AVAILABLE`. Anything that `require()`s it must tolerate extra exports but not their removal.
- `skills/nbder-ima-kb-ops/lib/ima-client.cjs` `require()`s `ima_api.cjs` **in-process** (no subprocess) via `loadImaApi()`: resolution order `IMA_API_SCRIPT` → `IMA_SKILL_DIR` → `~/{.jcode,.claude,.trae-cn,.codex,.config/opencode}/skills/nbder-ima-skill` → sibling `../nbder-ima-skill` → cwd; an old `ima-skill` directory is accepted only as a transition fallback at each level (priority: new name first). It relies on `module.exports.imaApi(apiPath, body, options)` and on `options.profile/debug` being honored. `callIma()` wraps it: a `-200` (skill update available) is logged once and retried (ima_api.cjs already marked today's check done), `110021` rate limit backs off 1s/2s, `110010` retries once; everything else surfaces as `ImaApiError{code,msg}`.
- `nbder-ima-kb-ops` reads publisher data (not code): `audit.cjs --publisher` takes kbIds from `publisher/topics.json`; `summary.cjs` reads `publisher/topics.json` + `publisher/publisher-state.json` (schema v2 only, `_legacy` ignored). Both tolerate a stale kbId by re-resolving via `search_knowledge_base` on the exact `kbName`.

### Real IMA OpenAPI shapes (2026-12) — documented in `skills/nbder-ima-skill/knowledge-base/references/api.md` § 实测补充

Upstream official docs lag; nbder-ima-skill carries the observed shapes in `api.md` (「实测补充」table, `KnowledgeInfo`/`FolderInfo`/`SearchedKnowledgeBaseInfo` tables, error code `220004`). `lib/ima-client.cjs` in nbder-ima-kb-ops normalizes both the documented and the observed shapes; keep that dual handling when touching it.

- `knowledge_base_id` is now `ima_kb_XXXXXXXX`; old base64-style ids return `code=220004`. `publisher/topics.json` was migrated to the new id on 2026-12-02 (`ima_kb_x8iWHMZ7`) and `publisher-state.json`'s `byKb` key was renamed with the cursor corrected to `last_index=2` (topics 0/1/2 already exist in the KB); pre-migration copies are `publisher/*.bak-20261202`.
- `search_knowledge_base` items are `{kb_id, kb_name, cover_url, member_count, content_count, description, creator, role_type, base_type}` — not `{id, name}`. `content_count`/`member_count` are numeric strings.
- `get_knowledge_list` items are `{media_id, media_type, parent_folder_id, tags, title}`; folders are `media_type=99` with `media_id=folder_xxx` (no `folder_id` key); root items have `parent_folder_id === knowledge_base_id`. `current_path[].file_number/folder_number` are `"0"` strings and unusable for counts. Titles are truncated to ~40 chars with `..`/`...`; IMA appends `_YYMMDDHHmmss_N.` to duplicate titles (rules.cjs `normalizeTitle` strips it).
- **The official 1.1.10 docs are not the full API.** 15 more endpoints (merged 2026-12-04 from the ima sandbox skill `ima-knowledge`) live in `knowledge-base/references/tag.md` (5 tag APIs), `manage.md` (create/update KB, create folder, rename, top, move), `permission.md` (3), plus `search_knowledge_base_in_square` in `api.md` §11. Verification status is stated at the top of each file: tags fully verified with a transient tag (state restored); manage + permission **unverified** (they create undeletable content). `export_media_for_ima_sandbox` is sandbox-only (`220030` with a normal key) and deliberately not offered.
- Observed 2026-12-04: `get_knowledge_list` takes `tags` (any-of match, case-sensitive, **KB-wide — `folder_id` is ignored**, subfolder entries are returned) plus name double-check params `knowledge_base_name` / `folder_name` (mismatch → `220001`, no data). `search_knowledge` works without `cursor` and returns only `info_list` (no pagination fields). `search_knowledge_base` accepts `knowledge_base_id` (with `query: ""`) and its `role_type` (创建者/管理员/普通成员) gates writes. Tag names are 1–25 chars (`code=51` otherwise); `tag_list` requires `limit`.
- `nbder-ima-kb-ops/lib/ima-client.cjs` `listKnowledgeItems()` still sends only `knowledge_base_id`/`cursor`/`limit`/`folder_id` — the `tags` filter is not wired through to audit/summary yet.

### Publisher data flow

`config.json` → `publisher/topics.json` (schema v2, four layers: `creators[] → knowledgeBases[] → sections[] → topics[]`; `kbId`/`publishMode` embedded per KB, no `kbMap` needed) → `publish.cjs`: pre-flight checks → per-KB cursor in `publisher/publisher-state.json` (`byKb`, independent rotation `next_index=(last_index+1)%len`) → streaming SSE AI generation (any OpenAI-compatible API, `max_tokens=32768`, 120s idle timeout, 3 retries on 429/502/empty) → publish → state/log update. `scheduler.cjs` is a pure-Node timer (no cron), default daily 10:00. `lib/ima-logger.cjs` provides 4-level tagged logging.

### Mandatory invariants encoded in `nbder-ima-skill/SKILL.md` (preserve when editing)

- **UTF-8**: all notes write fields (`content`, `title`) for `import_doc`/`append_doc` must be validated as legal UTF-8 (irreversible garbling otherwise); file uploads must NOT be transcoded.
- **PowerShell 5.1**: request Body must be converted to a UTF-8 byte array for every API call (5.1 silently converts to GBK).
- **File upload gates** (4 ordered rules in `knowledge-base/SKILL.md`): `preflight-check.cjs` first (reject video / Bilibili / YouTube / `file://`, over-size, or image whose MIME/signature mismatch immediately, never ask "still try?"); `title` MUST equal `file_name` with extension; `check_repeated_names` before `create_media` (no replace, only keep-both with `_YYYYMMDDHHmmss`); non-zero `cos-upload.cjs` exit → stop, never call `add_knowledge`; `add_knowledge` must also return `code=0`. Scripts are referenced via `$SKILL_DIR` and request bodies built with `jq -n`, not hand-interpolated JSON.
- **`import_urls` requires `folder_id`**: pass `knowledge_base_id` for root; other folder-scoped APIs omit `folder_id` for root.
- notes vs knowledge-base routing: `append_doc` is a sensitive, irreversible operation — if the target note is not explicit, ask. Ambiguous "帮我记一下" must be clarified.
- **Note images (1.1.10)**: handled only by the notes module via `notes/scripts/note-images.cjs`, never through knowledge-base `create_media`/`add_knowledge`/`get_media_info`. Original file must be < 3 MiB, PNG/JPEG/WebP, with real-signature/MIME consistency; mixed Markdown is split into text+one-image batches, preflight all images before any `append_doc`, stop on first failed batch.
- Never expose `knowledge_base_id` / `media_id` / `folder_id` / `note_id` to end users; note bodies are private in group chats.
- **Management write gate** (`knowledge-base/SKILL.md` §管理类写操作安全门, root rule 7): for tag/manage/permission writes — confirm target + `role_type` (普通成员 → refuse), always pass the name double-check params and stop on `220001` instead of dropping them, act only on an explicit user request, and preview the blast radius (counts via `tag_list` / `get_knowledge_list tags=[…]`) before `tag_delete`, `tag_rename`, cross-KB moves or permission changes. There is no delete/undo API for KBs, folders or files — never invent one; tell the user to use the ima client. IDs are passed verbatim.
- **nbder-ima-kb-ops write safety**: `audit.cjs` / `summary.cjs` never call a write endpoint; the writers are `note-to-kb.cjs` and `import-urls.cjs` (since 0.2.0, when the `ima-kb-audit-and-enrich` procedure was merged in). `note-to-kb.cjs` validates the target KB (`get_knowledge_base`) **before** `import_doc`, so a `220004` stale id cannot leave an orphan note; if `add_knowledge` fails after the note was created it emits the `note_id` plus the exact `--note-id` retry command. `import_doc` is called without `title` (`ImportNoteReq` has no such field) — the title comes from the H1, which `note-content.cjs` prepends when missing. `import-urls.cjs` resolves the KB by name or id (220004 guard), refuses when `role_type` is 「普通成员」, resolves the folder (root = KB id, because `import_urls` requires `folder_id`), sends flat `urls` batches of ≤10, stops at the first batch-level error (later entries stay `not-imported`), then verifies each accepted `media_id`: still listed in the folder + `search_knowledge` finds it for the entry's 特征句. Only `indexed` counts as success; `ret_code=0` alone does not. There is no delete API, so a bad import cannot be undone programmatically — the Markdown report never prints `media_id` and the procedure says to list junk for the user to remove in the ima client.
- **Why `search_knowledge` is the verification signal (measured 2026-12-07, read-only)**: `get_knowledge_list` items carry only `{media_id, title, parent_folder_id, tags, media_type}` — no parse state. `get_media_info` returns `url_info.url` that is a signed `*.ima.myqcloud.com` snapshot (with required headers) for files, the original `mp.weixin.qq.com` link for WeChat articles, an `https://ima.qq.com/wiki/?shareId=…` viewer shell (~13KB HTML, not the body) for web pages, and a `chrome://note` link for notes. `search_knowledge` returns up to 25 items with an empty `highlight_content`; a 6-char phrase from an existing item's title returned that `media_id` at rank 1. The connector-only fields `media_state` / `parse_progress` / `file_size` are not available through OpenAPI.
- **No `process.exit()` in nbder-ima-kb-ops scripts**: on Windows with redirected pipes it can hit a libuv assertion (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, exit `0xC0000409`). Set `process.exitCode` and let the event loop drain.

## Docs map

- `README.md` — install, credential setup (3 methods + multi-profile), verification, update.
- `skills/nbder-ima-skill/SKILL.md` — routing, 全局规则, credential priority, API template, error model, update check, detailed UTF-8 / PowerShell rules.
- `skills/nbder-ima-skill/{notes,knowledge-base}/SKILL.md` + `references/api.md` — endpoint decision tables, enums, pagination, error codes; `knowledge-base/references/{tag,manage,permission}.md` — extension APIs (verification status in each file header).
- `skills/nbder-ima-publisher/SKILL.md` — full publisher workflow, CLI, config, prompt templates, troubleshooting; `references/` for troubleshooting, error codes, KB configuration, workflow review; `CHANGELOG.md` for v2.x history.
- `skills/nbder-ima-kb-ops/SKILL.md` — decision table (audit / summary / note-to-kb / import-urls), rule table with severities, CLI flags, exit codes, and the observed-vs-documented API shapes; `references/enrich.md` — inventory-and-enrich procedure (channel mapping vs the ima-mcp connector, verification ladder, known-failing sources, source-search and citation discipline, report structure).
- `skills/nbder-skill-creator/SKILL.md` — eval/benchmark/description-optimization loop; `agents/*.md` for grader/comparator/analyzer; `references/schemas.md` for eval JSON schemas.

## Gotchas

- Current skill version is `1.1.10` — `skills/nbder-ima-skill/meta.json` is the runtime source of truth (`README.md` verification commands are kept in sync). It also carries `name` and `update_check.enabled=false`: `ima_api.cjs` skips the official version check (unless `IMA_FORCE_UPDATE_CHECK=1`) so clients are not redirected to install the official package. Updating means `git pull` + re-copying the directory.
- Examples inside SKILL.md use `$SKILL_DIR` (set in the API template) and a shell function `ima_api`; in this repo call `node skills/nbder-ima-skill/ima_api.cjs <apiPath> <body> <options>` directly.
- This fork keeps local enhancements that upstream 1.1.10 dropped/never had: multi-profile credentials (INI/JSON `~/.config/ima/config`), `--debug` output, `compareVersions` semver update check, and `count-knowledge-bases.cjs`. After any future upgrade, re-run `node test-profiles.cjs` — it fails if `loadConfigProfiles` / debug output disappear.
- Credentials are gitignored at the root (`config`, `client_id`, `api_key`, `*.config`) and publisher (`config.json`, `captured-qa-request*.json`, `instances/`, state/logs/articles). Never create or commit files containing real keys.
- Update-check state lives at `~/.config/ima/last_update_check`; delete it or set `IMA_FORCE_UPDATE_CHECK=1` to re-trigger.
- Installed copies on this machine (3 agents): `~/.jcode/skills`, `~/.trae-cn/skills` (publisher's default `scriptPath`), `~/.codebuddy/skills`. They were switched to `nbder-ima-skill` on 2026-12-02: the old `ima-skill` dirs were moved out of `skills/` into `<agent>/skills_backup/ima-skill-1.1.10-renamed-20261202/` (not deleted), so the agent sees only the new skill. clawhub's `_meta.json` is deliberately not carried over (it would make clawhub offer to overwrite the fork). After editing anything under `skills/nbder-ima-skill`, re-sync all three and verify by per-file hash — a copy that drifts is worse than a copy that lags. `nbder-ima-kb-ops` picks the installed copy first; to exercise it against the repo copy set `IMA_API_SCRIPT=<repo>/skills/nbder-ima-skill/ima_api.cjs`.
- SKILL.md frontmatter must stay within the Agent Skills key set (`name`, `description`, `license`, `allowed-tools`, `metadata`, `compatibility`) — `nbder-skill-creator/scripts/quick_validate.py` enforces it for all four skills. Extra keys (`homepage`, `version`, `requires`, …) go under `metadata`, which is an open object; nothing in the repo parses frontmatter programmatically, so this is purely declarative.
- Probe scripts that take a target path and an output path: with `node probe.cjs <a> <b>` the arguments are `process.argv[2]`/`[3]` (`argv[1]` is the script itself). A probe that wrote its JSON "result" to `argv[2]` overwrote the installed `ima_api.cjs` files on 2026-12-02; they were restored from the repo. Pass paths via env vars or `node --check` the target before touching it.
- On this machine PowerShell mangles `\"` inside single-quoted args; pass JSON to `ima_api.cjs` via a tiny node wrapper (`require('./ima_api.cjs').imaApi(...)`) or a file instead of inline quoting. Redirect node stdout/stderr to files before reading — the IDE parses node stderr as XML.
