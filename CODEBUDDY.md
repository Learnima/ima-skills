# CODEBUDDY.md

This file provides guidance to CodeBuddy Code when working with code in this repository.

## What this repo is

A collection of installable agent **Skills**, not an application. There is no `package.json`, no build step, no linter, no test framework, and no dependencies to install. Code is standalone `.cjs` (Node) and `.py` (Python) scripts run directly with `node` / `python`.

- Runtime requirement: Node.js >= 18 (uses built-in `fetch`), declared in `skills/ima-skill/meta.json` → `required_binaries`.
- `skills/nbder-skill-creator` additionally needs Python 3 + PyYAML (`quick_validate.py`); `run_eval.py` / `run_loop.py` invoke the `claude` CLI as a subprocess.
- Skills are **installed by copying the entire directory** into an agent's skills dir (`~/.jcode/skills/`, `~/.claude/skills/`, etc.). Copy all of `ima-skill/`, never just `SKILL.md` — the submodules and scripts are required at runtime (README.md).

## Layout

```
skills/ima-skill/                  # main product: IMA OpenAPI skill (notes + knowledge-base)
  SKILL.md                        # root skill: routing table, mandatory rules, credential setup, API template
  ima_api.cjs                     # single API gateway (CLI + require-able module)
  meta.json                       # version + required_binaries (runtime version source of truth)
  notes/                          # SKILL.md, references/api.md, scripts/ (note-images.cjs)
  knowledge-base/                 # SKILL.md, references/api.md, scripts/ (preflight, COS upload, count)
skills/nbder-ima-publisher/       # automated "knowledge account" publisher (v2.x), separate skill
  SKILL.md, README.md, CHANGELOG.md, config.json.example
  scripts/                        # publish.cjs, scheduler.cjs, count-kb.cjs, test-*.cjs, enable.sh
  lib/                            # ima-sdk.cjs, ima-logger.cjs
  publisher/                      # topics.json, publisher-state.json, articles/, logs/
  references/                     # workflow-review, kb-configuration, troubleshooting, error-codes
skills/nbder-skill-creator/       # vendored skill-creator (eval/benchmark/description optimizer)
  SKILL.md, agents/, references/schemas.md, scripts/*.py, eval-viewer/
test-profiles.cjs                 # root-level integration test for credential profiles
README.md                         # install + credential setup + usage examples
```

## Commands

### Core API entry point

```bash
node skills/ima-skill/ima_api.cjs "<apiPath>" '<bodyJSON>' '<optionsJSON>' [--debug] [--force-update-check]

# example
node skills/ima-skill/ima_api.cjs "openapi/list_docs" '{"limit":10}' '{}' --debug
node skills/ima-skill/ima_api.cjs "openapi/wiki/v1/search_knowledge_base" '{"query":"","cursor":"","limit":20}' '{"profile":"company"}'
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
python skills/nbder-skill-creator/scripts/quick_validate.py <skill-dir>   # SKILL.md validation
```

"Run a single test": there is no per-case CLI selector — run the single test script file for that suite; to isolate one case, edit the plain `test(name, fn)` / assertion calls in that file. `test-profiles.cjs` uses fake credentials, needs no network, and temporarily backs up then restores `~/.config/ima/config`, `client_id`, `api_key`.

### Helper scripts (ima-skill)

```bash
node skills/ima-skill/knowledge-base/scripts/preflight-check.cjs --file <path> [--content-type <mime>]  # upload gate 1; emits file_name/file_ext/file_size/media_type/content_type; validates image magic bytes
node skills/ima-skill/knowledge-base/scripts/cos-upload.cjs --file <path> --secret-id ... --secret-key ... --token ... --bucket ... --region ... --cos-key ... --content-type ... --start-time ... --expired-time ... [--timeout 300000]
node skills/ima-skill/knowledge-base/scripts/count-knowledge-bases.cjs [--profile <name>]
node skills/ima-skill/notes/scripts/note-images.cjs --note-id <id> (--file <path> | --content <text>) [--dry-run]   # 1.1.10: insert images into notes
node skills/ima-skill/notes/scripts/note-images.cjs --url <local-image-path>   # get a temporary download_url for a local image
```

### Publisher CLI (run from `skills/nbder-ima-publisher/`)

```bash
cp config.json.example config.json     # config.json is gitignored; fill publisher.ai / publisher.openapi
node scripts/publish.cjs --dry-run | --status | --list-kb | --kb <kbId> --index <N> | --reset | --verbose | --config <path>
node scripts/scheduler.cjs [--time 09:30] [--once] [--status] [--verbose]
node scripts/count-kb.cjs [--instance 020] [--ima-dir <path>] [--json] [--type 1003]   # cookie-based KB inventory
bash scripts/enable.sh                 # sandbox recovery: validates files/config/token
```

### Skill-creator scripts (run from `skills/nbder-skill-creator/`)

```bash
python -m scripts.aggregate_benchmark <workspace>/iteration-N --skill-name <name>
python -m scripts.run_loop --eval-set <json> --skill-path <dir> --model <model-id> --max-iterations 5 --verbose
python -m scripts.run_eval / improve_description / generate_report / package_skill
python eval-viewer/generate_review.py <workspace>/iteration-N --skill-name <name> --benchmark <benchmark.json>
```

## Architecture / big picture

### Skill loading = progressive disclosure

`SKILL.md` frontmatter (`name` + `description`) is the trigger; the body is loaded when triggered; `references/` and `scripts/` are read/executed on demand. Start with `skills/ima-skill/SKILL.md`, then follow its **模块决策表** to `notes/SKILL.md` or `knowledge-base/SKILL.md`. Cross-module intents (e.g. "把知识库里的内容记到笔记", `media_type=11`) require reading **both** submodules in the documented order. Full API shapes live in each submodule's `references/api.md`.

### `ima_api.cjs` pipeline

1. `loadCredentials()` — 5 levels, highest first: explicit `options.clientId/apiKey` → env `IMA_OPENAPI_CLIENTID`/`IMA_OPENAPI_APIKEY` (also accepts `IMA_CLIENT_ID`/`IMA_API_KEY`) → `~/.config/ima/config` named profile via `options.profile` / `IMA_PROFILE` → config `[default]` section → legacy `~/.config/ima/client_id` + `api_key`. Config file accepts INI or JSON. `-100` "未找到 IMA 凭证" if none.
2. `--debug` / `IMA_DEBUG=1` prints credential source + priority reference to stderr.
3. Skill version from `meta.json` (or `IMA_SKILL_VERSION` / options), sent as `ima-openapi-ctx: skill_version=...` header.
4. Once-per-day update check via `openapi/check_skill_update`, gated by `~/.config/ima/last_update_check`; a failed check is silently skipped and the original request proceeds; force with `IMA_FORCE_UPDATE_CHECK=1` or `--force-update-check`. A newer version raises `-200` before the original request.
5. `POST https://ima.qq.com/<apiPath>` with `ima-openapi-clientid`, `ima-openapi-apikey`, `ima-openapi-ctx` headers, JSON body; returns raw text. All requests are POST + JSON to `ima.qq.com` only; file uploads additionally reach COS `*.myqcloud.com` using short-lived scoped creds from `create_media` (never the user's key).

### Cross-skill coupling — do not move/rename `ima_api.cjs` or `meta.json` blindly

- `skills/ima-skill/knowledge-base/scripts/count-knowledge-bases.cjs` `require()`s `../../ima_api.cjs`.
- `test-profiles.cjs` resolves `skills/ima-skill/ima_api.cjs` relative to `__dirname`.
- Publisher's `callImaApi` spawns `ima_api.cjs` via `execFileSync` with a 30s timeout and env-injected credentials; default path is `~/.trae-cn/skills/ima-skill/ima_api.cjs`, configurable as `publisher.openapi.scriptPath`.
- Publisher's `publishMode`: `openapi` (calls `ima_api.cjs`), `cookie` (`lib/ima-sdk.cjs` + captured login state), `auto` (openapi then fall back to cookie).

### Publisher data flow

`config.json` → `publisher/topics.json` (schema v2, four layers: `creators[] → knowledgeBases[] → sections[] → topics[]`; `kbId`/`publishMode` embedded per KB, no `kbMap` needed) → `publish.cjs`: pre-flight checks → per-KB cursor in `publisher/publisher-state.json` (`byKb`, independent rotation `next_index=(last_index+1)%len`) → streaming SSE AI generation (any OpenAI-compatible API, `max_tokens=32768`, 120s idle timeout, 3 retries on 429/502/empty) → publish → state/log update. `scheduler.cjs` is a pure-Node timer (no cron), default daily 10:00. `lib/ima-logger.cjs` provides 4-level tagged logging.

### Mandatory invariants encoded in `ima-skill/SKILL.md` (preserve when editing)

- **UTF-8**: all notes write fields (`content`, `title`) for `import_doc`/`append_doc` must be validated as legal UTF-8 (irreversible garbling otherwise); file uploads must NOT be transcoded.
- **PowerShell 5.1**: request Body must be converted to a UTF-8 byte array for every API call (5.1 silently converts to GBK).
- **File upload gates** (4 ordered rules in `knowledge-base/SKILL.md`): `preflight-check.cjs` first (reject video / Bilibili / YouTube / `file://`, over-size, or image whose MIME/signature mismatch immediately, never ask "still try?"); `title` MUST equal `file_name` with extension; `check_repeated_names` before `create_media` (no replace, only keep-both with `_YYYYMMDDHHmmss`); non-zero `cos-upload.cjs` exit → stop, never call `add_knowledge`; `add_knowledge` must also return `code=0`. Scripts are referenced via `$SKILL_DIR` and request bodies built with `jq -n`, not hand-interpolated JSON.
- **`import_urls` requires `folder_id`**: pass `knowledge_base_id` for root; other folder-scoped APIs omit `folder_id` for root.
- notes vs knowledge-base routing: `append_doc` is a sensitive, irreversible operation — if the target note is not explicit, ask. Ambiguous "帮我记一下" must be clarified.
- **Note images (1.1.10)**: handled only by the notes module via `notes/scripts/note-images.cjs`, never through knowledge-base `create_media`/`add_knowledge`/`get_media_info`. Original file must be < 3 MiB, PNG/JPEG/WebP, with real-signature/MIME consistency; mixed Markdown is split into text+one-image batches, preflight all images before any `append_doc`, stop on first failed batch.
- Never expose `knowledge_base_id` / `media_id` / `folder_id` / `note_id` to end users; note bodies are private in group chats.

## Docs map

- `README.md` — install, credential setup (3 methods + multi-profile), verification, update.
- `skills/ima-skill/SKILL.md` — routing, 全局规则, credential priority, API template, error model, update check, detailed UTF-8 / PowerShell rules.
- `skills/ima-skill/{notes,knowledge-base}/SKILL.md` + `references/api.md` — endpoint decision tables, enums, pagination, error codes.
- `skills/nbder-ima-publisher/SKILL.md` — full publisher workflow, CLI, config, prompt templates, troubleshooting; `references/` for troubleshooting, error codes, KB configuration, workflow review; `CHANGELOG.md` for v2.x history.
- `skills/nbder-skill-creator/SKILL.md` — eval/benchmark/description-optimization loop; `agents/*.md` for grader/comparator/analyzer; `references/schemas.md` for eval JSON schemas.

## Gotchas

- Current skill version is `1.1.10` — `skills/ima-skill/meta.json` is the runtime source of truth (`README.md` verification commands are kept in sync).
- Examples inside SKILL.md use `$SKILL_DIR` (set in the API template) and a shell function `ima_api`; in this repo call `node skills/ima-skill/ima_api.cjs <apiPath> <body> <options>` directly.
- This fork keeps local enhancements that upstream 1.1.10 dropped/never had: multi-profile credentials (INI/JSON `~/.config/ima/config`), `--debug` output, `compareVersions` semver update check, and `count-knowledge-bases.cjs`. After any future upgrade, re-run `node test-profiles.cjs` — it fails if `loadConfigProfiles` / debug output disappear.
- Credentials are gitignored at the root (`config`, `client_id`, `api_key`, `*.config`) and publisher (`config.json`, `captured-qa-request*.json`, `instances/`, state/logs/articles). Never create or commit files containing real keys.
- Update-check state lives at `~/.config/ima/last_update_check`; delete it or set `IMA_FORCE_UPDATE_CHECK=1` to re-trigger.
