# kaggle_insights Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:test-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增离线只读进展洞察工具，把「跑到哪一步 / 产物是否一致 / 下一步调什么」变成一次结构化工具调用。

**Architecture:** 新 Python 模块 `engine/kauto/insights.py` 读 `kapi.work_dir(slug)` 的本地 JSON/CSV/npy sidecar；`cli.py` 加 `insights` 子命令；`src/tools.ts` 加 `kaggle_insights` 薄封装并进 `helpPayload` 索引。宿主层不含业务逻辑。

**Tech Stack:** Python 3.10+（标准库 hashlib/json/pathlib）、TypeScript + vitest、现有 `defineTool`/`invoke`/`fromRun`。

## Global Constraints

- 只做本地提交，不 push GitHub。
- 状态变更类命令（插件安装/重载/注入/升级）须先确认；本任务不涉及。
- `src/tools.ts`、`engine/kauto/cli.py`、`engine/run_all_tests.py`、README.md、docs/*.md 含 CRLF 行：编辑必须用 Node `fs` 按 `\r?\n` 锚点替换，不要用 LF `old_string`。
- 跑引擎测试带 `PYTHONIOENCODING=utf-8`（否则 GBK 控制台 UnicodeEncodeError 中断整个套件）。
- 引擎脚本 cwd = `engine/`。
- 新增 `engine/kauto/*.py` 后 README 模块清单必须出现该文件名（test_readme_sync.py 强校验）。

---

### Task 1: 行为级红测 + 注册

**Files:**
- Create: `engine/tests/test_insights.py`
- Create: `tests/insights-tool.test.ts`
- Modify: `engine/run_all_tests.py:139-140`（PROBE 末尾加 `"test_insights.py",`）

- [ ] **Step 1** 写两个测试文件（不写生产代码；`from kauto import insights` 缺席时打印结构化 FAIL 并 exit 1，不抛 traceback）
- [ ] **Step 2** 按 CRLF 边界注册进 PROBE（90→91）
- [ ] **Step 3** 跑 `npx vitest run tests/insights-tool.test.ts` 与 `python engine/tests/test_insights.py`，确认**正确变红**（FAIL 而非崩溃/恒绿）

### Task 2: GREEN 最小实现

**Files:**
- Create: `engine/kauto/insights.py`（`def build(slug: str) -> dict`）
- Modify: `engine/kauto/cli.py`（`def cmd_insights(args) -> int`、`sub.add_parser("insights")`、顶部 docstring）
- Modify: `src/tools.ts`（`kaggle_insights` make 块、`helpPayload` 索引）

- [ ] **Step 1** 实现 `build`：按 spec 的 stage 优先级 + 两类一致性检查 + read_errors
- [ ] **Step 2** CLI 与工具层接线（工具 argv 只有 `['insights', slug]`，不带引擎不认的选项）
- [ ] **Step 3** 跑定向测试到全绿 + `npx tsc -p tsconfig.json --noEmit`

### Task 3: 忠实变异验证

- [ ] **Step 1** 字节备份 GREEN 文件；分别把 `--no-container` 式地撤回：① `provenance_matches` 计算 ② `stale_predictions` 计算 ③ `kaggle_insights` 的 argv（改成不存在的命令）——每次红测必须变红
- [ ] **Step 2** 精确恢复，确认 `byte-identical restored: true`，重跑定向测试全绿

### Task 4: 文档与数字同步

**Files:** `README.md`, `docs/STATUS.md`, `docs/ARCH.md`, `docs/AUDIT-FIXES.md`, `CHANGELOG.md`

- [ ] **Step 1** 同步 26→27 工具、90→91 引擎回归、22→23 子命令、350→353 vitest、24→25 模块、96→97 测试脚本、30→31 TS 文件；README 工具表/模块清单/能力段加 `kaggle_insights` 与 `insights.py`
- [ ] **Step 2** AUDIT-FIXES 追加 R62（含红测输出、变异证据、教训）；CHANGELOG 加新能力
- [ ] **Step 3** 跑 `tests/readme-claims.test.ts` 与 `engine/tests/test_docs_sync.py` / `test_readme_sync.py`

### Task 5: 全量验证 + 本地提交

- [ ] **Step 1** 后台跑 `tsc` / `vitest` / `build`（→ `_tsc_r62.log` 等）与 `engine/run_all_tests.py`（→ `_engine_tests23.log`）
- [ ] **Step 2** 收集两个 job，读回构建产物 kB，回填 STATUS 构建产物数字
- [ ] **Step 3** `git diff --check` + `grep MUTANT` + `git status --short` 确认只有预期文件
- [ ] **Step 4** `git add -A && git commit -m "feat: 离线进展洞察 kaggle_insights"`（本地，不 push），读回 `git status --short` 与 `get_goal`
