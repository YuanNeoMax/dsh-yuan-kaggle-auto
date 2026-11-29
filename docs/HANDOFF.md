# Kaggle 自动参赛插件 —— 完整交接文档

> 生成时间：2026-11-21 23:05；最后更新：2026-11-29 12:05（Asia/Shanghai）
> 适用对象：接手 `dsh-yuan-kaggle-auto` 的新会话 / 新维护者
> 目标：读完本文即可知道「项目是什么、现在在哪、改哪里、怎么验、哪些坑不能踩、上一轮清理了什么」。
> 信息来源：本仓库 `README.md` / `docs/STATUS.md` / `docs/ARCH.md` / `docs/AUDIT-FIXES.md` / `CHANGELOG.md` 的当前内容，以及 2026-11-14 至 11-29 的逐轮自审、rc.5 适配、观测/模型同步和 UI 改造记录。

---

## 0. 操作铁律（先读这一条）

1. **会改变机器状态的命令必须先得到用户明确确认**：插件安装 / 卸载 / 重载 / 注入 / 升级、`pnpm install`、`git push`、`npm publish`、重启、驱动操作、压测。
2. **只读操作、本地源码编辑、跑测试、本地 git commit 可直接执行**。
3. **只做本地提交，不推送 GitHub**。当前分支 `main` 领先 `origin/main` **37 个提交**，全部未推送 —— 这是有意的，不要替用户 push。
4. 宿主重启可能让后台任务与工具回话失联；续做前先核实 `git status`、`job_list`、`get_goal`，再重试有副作用的操作。
5. 环境：宿主 DSH 0.2.2-rc.5 / cordis 4.1.0 / schemastery 3.19.0；本会话 cwd `D:/mumu`；DSH file policy = danger-full-access；审批提示已禁用（不要设置 `sandbox_permissions`）。插件最低宿主版本已提升到 rc.5。
6. 引擎解释器固定为 `D:/mumu/kaggle-auto/.venv/Scripts/python.exe`，系统 python 没有 pandas。引擎测试**必须**以 `engine/` 为 cwd 运行，否则相对夹具 `work/demo-comp` 不存在。

---

## 1. 项目定位与现状快照

### 1.1 一句话

一个 DSH 插件 + 内置 Python 引擎：把 Kaggle 竞赛全流程（下载 → 切分 → 基线 → LLM 迭代 → 融合 → 校验 → 提交 → 读榜分）交给 AI 自动完成；装上后点一次初始化即可用。

### 1.2 关键数字（截至 2026-11-29）

| 项 | 值 |
|---|---|
| 版本 | 0.3.1 |
| 仓库 | https://github.com/YuanNeoMax/dsh-yuan-kaggle-auto |
| HEAD | `777e158 fix(ui): remove native button frames from flat controls` |
| 分支 | `main`，领先 `origin/main` 37 个提交，全部未 push |
| tag | `v0.2.0`、`v0.3.0`（0.3.1 尚未打 tag） |
| 宿主层 | 27 个 `kaggle_*` 工具、14 条面板路由 |
| 引擎层 | 27 个 `engine/kauto/` 模块、23 个 CLI 子命令 |
| TS 测试 | vitest **422 项 / 50 文件**全通过 |
| 引擎测试 | run_all_tests.py **95 项**（91 PASS + 4 SKIP） |
| 引擎脚本 | 100 个 `engine/tests/test_*.py`（95 项注册进 run_all_tests，其余为布局守卫与手动脚本） |
| 构建产物 | `lib/index.js` 124.66 kB / `lib/client.js` 72.37 kB + 21 个 `.d.ts` |
| 审计修复 | 17 条审计发现 + 66 条自审修复（R1–R67）全部完成 |
| 目标状态 | 已标记 complete（goal-665cfaf7-afe8-44c8-a12d-f38388c38f02） |

### 1.3 最近一次全量验证（UI 边框修复，2026-11-29）

| 检查 | 结果 |
|---|---|
| `npx tsc -p tsconfig.json --noEmit` | exit 0，日志 0 bytes |
| `npx vitest run` | exit 0，50 files / 422 tests 通过 |
| `npm run build` | exit 0，Build complete（`lib/index.js` 124.66 kB / `lib/client.js` 72.37 kB） |
| 引擎 `run_all_tests.py` | exit 0，「全部通过（95 项）」= 91 PASS + 4 SKIP |
| `git diff --check` | exit 0 |
| `git status --short` | 干净（提交后） |

上述结果由本轮重新运行取得；所有 `_` 开头的过程日志已在本次交接中清理（见 §7），结论已沉淀于本文与 `CHANGELOG.md` / `docs/AUDIT-FIXES.md`。

### 1.4 提交历史（本地，未 push，由旧到新）

| 提交 | 内容 |
|---|---|
| `75caa0c` / `5845d99` | 早期文档：STATUS 快照、README 仓库卫生约定 |
| `b8ba389` | **审计 17 条** —— 路由真验签、pnpm 注入、slug 消毒、候选环境、外部文本隔离 |
| `a222c75` | UI 设置面板重做（分组、吸底保存、可取消任务、secret 字段） |
| `7dc85e0` | 第二轮自审 6 条（归档节点 id 校验、切分三处隐患、死代码与解码） |
| `04588ee` | 第四/五轮自审（假 PASS、静默失败与恒真断言） |
| `4fde4ad` | 第六轮自审（永不消失的警告行、无测试的危险工具、从没跑过的文档检查） |
| `340c32d` | R54 —— `meta.json` 少写 `submittable` 键 |
| `cf81d2c` | R55 —— 回退后旧融合仍被提交 |
| `ff8a38b` | R56 —— model 被当成 base、external 直接崩 |
| `14432f9` | R57 —— 多列提交第二列起没有自检 |
| `920cd35` | R58 —— 失败提示可聚焦并钉住并行取数（UI/UX） |
| `a892192` | R59 —— 环形缓冲绕环后轮询游标钉死 |
| `02daee0` | R60 —— 唯一轮询路径不触发 finished job 回收 |
| `d848a4d` | R61 —— 截止门只守 submit 不守 run |
| `d8ac1c0` | **R62 新功能** —— 离线进展洞察 `kaggle_insights` |
| `1c2561c` | R63/R64 —— 洞察指纹判据、回归运行器假红 |
| `e7297ca` | R65 —— 候选沙箱前缀判断放行同级目录 |
| `096ed6a` | R66 —— 提交前校验桥接吞掉 stderr 失败理由 |
| `3ed67a8` | R67 —— 提交桥接保留 stderr 失败原因 |
| `20ce06d` | DSH rc.5 兼容、prompt 热重载、老版本自动升级 |
| `a9a11b6` | Kaggle CLI 会话旁路观测与只读面板 |
| `c357781` | Kaggle 引擎跟随宿主输入框模型选择 |
| `ee0d6f3` | 字段校验、保存反馈与语义图标 |
| `fa42334` | 卡片布局与 remote.settings 注入报错修复 |
| `cc73073` | 动作/配置区域去方格化 |
| `98a90b2` / `1a55744` / `f79e79d` | 0.3.1 构建戳、强制竖排、manifest 版本同步 |
| `1964192` / `0b4cee7` / `55d509c` | 左对齐、OpenCode 扁平布局、字段列表竖排 |
| `b7e5fc7` / `e817a74` | tab 分页与日志空状态 |
| `3a1f267` / `ae7e1a4` / `777e158` | 透明背景、quiet 选择器修正、原生按钮边框清除（HEAD） |

### 1.5 2026-11-29 新增能力与安装状态

- **rc.5 兼容**：宿主最低版本提升到 DSH 0.2.2-rc.5；prompt 通过 `systemPrompt.section()` 的函数值 text provider 实现配置热重载；安装器比较最低版本，避免已装高版本被旧 range 降级。
- **Kaggle CLI 会话观测**：`engine/kauto/observe.py` 旁路写 `work/<slug>/llm_session.jsonl`，记录模型、effort、prompt、response、耗时与诊断；写入失败不影响迭代。面板「观测」tab 只读展示节点与事件。
- **模型选择同步**：每次引擎调用实时读取 `agentDefaultModel.currentSelection()`，仅注入 `KAUTO_LLM_MODEL` 与 `KAUTO_LLM_EFFORT`；不把 DSH 内部 provider id 注入引擎。手动 `llmModel` / `llmBaseUrl` 优先。
- **设置页 UI**：改为 OpenCode 风格 tab 页面（开始/状态/查排行/观测/配置/日志）；配置字段单列一行一项；移除卡片底色与原生按钮边框；tab 仅保留下划线，主按钮与开关保留填充。
- **宿主 CSS 坑**：运行时 UnoCSS 曾不编译 `flex-col`，原生 `button` 也保留默认边框。布局与 quiet 控件必须在 `panelCss` 用原生 CSS 强制 `display:flex`、`flex-direction:column`、`background:transparent`、`border:0`。属性选择器要写 `[data-ykg-quiet="true"]`，否则布尔 false 也会命中。
- **桌面安装验证**：desktop profile 已通过 `package.json` bundles 与 `cordis.patch.yml` 声明式装配；重启后 `kaggle_help` / `kaggle_insights` 返回 `ok:true`。未使用 super-injector，未重复安装。Web GUI 裸地址需要鉴权，运行时 DOM 未直接检查；视觉结果仍需用户刷新设置页确认。

---

## 2. 结构：两层、两条边界

### 2.1 宿主层（TypeScript）只做装配

```
src/
  index.ts       插件入口：装配 tools / routes / prompt，锁表与 bridge
  auth.ts        宿主 cookie 真验签（HMAC + 过期 + Host/Origin/Sec-Fetch）
  config.ts      schemastery Config schema + resolveConfig（容错读）
  config-core.ts 配置核心常量
  paths.ts       PACKAGE_ROOT / DSH_HOME / venv / workRoot / engineDir / skillRoot
  python.ts      解释器探测、venv 生命周期、stamp、流式 spawn（含 .cmd 引号化）
  setup.ts       installEngine（建 venv）/ readStatus（体检）/ pipArgs
  runner.ts      引擎调用：拼 argv/env → spawn → 三档输出解析
  tools.ts       27 个 kaggle_* 工具 + invoke + fromRun + 提交门 + planRounds
  installer.ts   一键装 ego + 逆序回滚 + 最低宿主版本检查
  routes.ts      14 条面板 HTTP 路由 + dsh-auth 守卫 + 真 disposer
  jobs.ts        作业日志环形缓冲（绝对序号游标）+ 回收
  slug.ts        工具边界 slug 消毒
  prompt.ts      模型可见的能力说明（section text provider 热重载）
  host-model.ts  宿主输入框模型选择读取与环境变量映射
  observe.ts     Kaggle CLI 会话旁路文件读取
  observe-view.ts 观测节点/事件视图汇总
  client/        设置面板（React + UnoCSS，usePersistedState，手绘 SVG 图标）
    index.tsx    面板主组件
    icons.ts     图标（mask + currentColor）
    board.ts     结构化 BoardRow 汇总
```

### 2.2 引擎层（Python）是唯一业务逻辑所在

```
engine/kauto/       27 个模块
  cli.py           23 个子命令入口与逐步编排
  kapi.py          Kaggle 语义：状态、提交直连、slug 与节点 id 校验、ROOT
  prep.py          下载 + 切分（随机/分层/时间/按组）+ schema 推断
  model.py         特征矩阵、LightGBM 基线、K 折 CV、submission 生成
  iter.py          LLM 树搜索：起草、改进、调试、择优、停滞换方向
  blend.py         多候选融合：相关性过滤、贪心权重、验收门、失效化
  submit.py        提交闭环：截止检查、溯源指纹、官方规则、收据
  subcheck.py      submission 自检：结构层 + 官方规则层
  skillbridge.py   可选桥接：解法检索、官方评测页、validate/submit/leaderboard
  manifest.py      运行环境快照与代码指纹
  journal.py       节点日志（并行安全）
  archive.py       节点归档与回退（只增不删）+ invalidate_blend
  storage.py       抗静默损坏写盘（tmp + fsync + 回读比对）
  timebudget.py    候选超时估算
  dataoverview.py  数据概览（进 prompt 前隔离）
  quarantine.py    外部文本随机边界隔离
  leakcheck.py     12 条静态泄漏审查
  llm.py           LLM 通道解析（DSH 网关 / our-free-model / 凭据 / ollama）
  llmio.py         流式调用、重试、代码块提取、会话观测接线
  observe.py       LLM 会话旁路落盘（llm_session.jsonl）
  _runner.py       候选执行：三层隔离、环境变量白名单、路径边界
  appcontainer.py  Windows AppContainer 原生隔离
  winjob.py        Job Object 资源限制
  ofm.py           our-free-model 转发探测
  runtime.py       线程数等运行时环境
  insights.py      离线进展洞察（只读、不联网、不写盘）
```

### 2.3 两条边界（判据）

- **宿主 / 引擎**：一个新功能是否需要被 Python 行为测试覆盖？需要就进 `engine/`。宿主只做与 Kaggle 语义无关的装配。
- **可写 / 只读**：`engine/` 是随 npm 包分发的只读源码；所有可写内容在 `KAUTO_ROOT`（默认 `<DSH_HOME>/kaggle-auto/`）。装进包后 `__file__` 落在 `node_modules`，按它推导可写路径会导致升级即丢数据、只读安装失败。目前只有 `kapi.py` 一处推导 `ROOT`，其余模块从它导入。

---

## 3. 一次调用的完整链路

```
模型调 kaggle_iterate { slug: 'titanic', rounds: 3 }
  └─ tools.ts invoke()
       ├─ deps.python()      python.ts: 显式 → env → venv → PATH（含依赖探测）
       ├─ deps.acquire(slug) jobs.ts: 同 slug 串行，不同 slug 并发
       ├─ runner.ts engineEnv()  注入 KAUTO_ROOT / THREADS / LLM / PROXY / KAUTO_SKILL_ROOT
       ├─ runner.ts spawn        cwd = engineDir（不是 workRoot！见 §6.1）
       └─ runner.ts lastJsonValue()  三档解析：整段 JSON → 尾部平衡 {} / [] → 结构化错误（带 stderr 尾三行）
  └─ engine: python -m kauto.cli iterate titanic --rounds 3
       └─ stdout 打 JSON，人类进度行在前部
```

**提交门（两道，缺一不可）**：
- `requireConfirm=true` 且 `confirm≠true` → 不追加 `--yes`，只跑 validate；
- `requireConfirm=false` 且 `confirm≠true` → 同样不追加；
- `confirm=true` → 追加 `--yes`，引擎真提交。
- `autoSubmit` 只表示 agent 可以自己决定调用，**从不放宽 confirm**。
- 引擎侧还有 `_pre_submit_gate`（溯源指纹、形状校验、官方规则、截止检查）。

---

## 4. 审计与修复历史（逐轮交接）

### 4.1 首轮完整审计 17 条（`b8ba389`）

| 组 | 条目与修法 |
|---|---|
| 安全 S1 | 路由守卫只验 cookie 名 → 新建 `src/auth.ts`，HMAC 验签 + 过期 + Host/Origin 栅栏。secret 只从 credentials `client-connection/browser-session` **只读**取，绝不 `modifyRecord`（会轮换 secret 踢掉全部会话） |
| 安全 S2 | install-ego 把任意 pnpm 开关当包名 → `specProblem` / `packageNameProblem` / `versionProblem` 在 split 后立刻校验 |
| 安全 S3 | slug 未消毒 → 宿主 `isSafeSlug()` + 引擎 `safe_slug()` + `work_dir()` + `_safe_extract()` 两侧都拦 |
| 安全 S4 | 宿主凭据进候选环境 → `_CANDIDATE_ENV_KEYS` 白名单 + AppContainer `environment_block()` |
| 安全 S5 | Kaggle writeup 未隔离进 prompt → `quarantine.wrap()` 随机后缀边界 + 中和外部自带标记；dataoverview 同样包裹 |
| 正确性 C1 | 三个死接线旋钮 → `KAUTO_NO_CONTAINER` / `KAUTO_KAGGLE_CLI` 真接线；`autoSubmit` 进系统提示但不绕 confirm |
| 正确性 C2 | job/cancel 取消不了子进程、id 可枚举 → `AbortController` 真取消 + 8 位随机 id |
| 正确性 C3 | 工具够不到引擎参数 → `kaggle_run` 5→20 参数、prepare 加 `--split`/`--no-skill`、prune 传 `--yes`、oof 补 `--timeout`/`--no-container` |
| 正确性 C4 | submit 预演不查截止 → `_deadline_gate` 前移 |
| 正确性 C5 | HTTP 200 吞异常 / readBody 静默截断 → 401/400/413/500 正确语义、`BodyTooLarge` |
| 正确性 C6 | 测试把缺陷锁成期望值 → 两个测试文件整体重写 |
| 工程 E1–E6 | work 产物入包、`lib/types` 缺产物、未提交/未跟踪、devDeps 落后、静默失败/GBK/board 拆列、`JOB_ROUTES` 死代码与 disposer → 逐项修正 |

UI/UX（`a222c75`）：用 ui-ux-pro-max / design_recommend 选 Swiss/Minimalism + 深色语义令牌；禁用 exaggerated-minimalism（不适合 dashboard/data-heavy）；WCAG 2.5.8、keyboard、reduced motion、light/dark contrast；宿主浏览器内 UnoCSS 不生成 `@container`，面板自带原生 `container-type`。面板形态：`data-ykg-root` 单外框、四态 PanelHeader + okCount/blockedCount、ACTIONS 分必需/可选两组、FieldGroup 用 `details/summary`、保存栏按 pending 出现、日志 `pre` 可聚焦。无字面色 / 无 font-semibold/bold / 无 Tailwind 调色板 / 无 emoji。

### 4.2 自审 R1–R67（66 条）主线

| 轮次 | 主题（按发现机制归类，不是流水账） |
|---|---|
| R1–R53 | **假 PASS / 静默失败 / 弱断言 / 返回值与落盘不一致**。修 prep `reset_index` 与时间解析；model coverage 先判、等频列序数编码、多分类 submission 取标签；blend 补 `_ylab` 与回归 y；subcheck `test=None` 与浮点 eps；submit/cmd_run/validate/prune 结构化输出与失败出口；setup LLM 行不恒 warn、connect 判 `llm.usable`；panel details 受控 open、刷新 disabled、save bar pending；契约测试按 `React.useCallback` 边界切函数（固定 1200 字符窗口会读到隔壁函数）。 |
| R54 | `meta.json` 在 notebook-only 分支前写盘，返回值有 `submittable` 而落盘缺键 → 写盘挪到分支后，并做忠实红测（只挪写盘、不留提前赋值）。 |
| R55 | 回退/改进后 `blend.json(ok=true)` 残留，`submission_from_best` 仍选旧融合 → `invalidate_blend(work)`，provenance 一致性。 |
| R56 | `llmio.py` 把 model 当 `resolve()` 的第一个位置参数 `explicit_base`，`resolve(prefer="external")` 崩 `UnboundLocalError` → `cfg = llm.resolve(explicit_model=model)`，`gw = None` 初始化。 |
| R57 | subcheck 只查第一列预测 → 遍历所有 val_cols，报 `预测列 {c} 出现异常大值`，加 `prediction_columns_checked`。 |
| R58 | uiuxskill design_review：Focusable Error Summary + Defer Await → 唯一 alert 可聚焦、`useEffect` 聚焦错误、契约钉 `void load()` / `void refreshStatus()` 不串行 await。 |
| R59 | jobs 环形缓冲绕环后 `nextOffset` 钉死在 2000 → `Job.totalPushed` 绝对序号游标。 |
| R60 | 只有 `/job` 轮询路径用 `jobs.get()`，它不 reap → `get()` 先 `reap()`。 |
| R61 | 截止门守 submit 不守 run → cli.py 在 `args.yes` 分支前查 deadline；tools.ts 把 exit 4 翻成 `competition_closed`（submit 与 run 都翻）。 |
| R62（新功能） | `kaggle_insights` / CLI `insights` / `insights.py`：只读 `work/<slug>/` 本地产物，输出 `stage` / `blockers` / `next_actions`；设计文档 `docs/superpowers/specs|plans/2026-11-15-kaggle-insights*`。 |
| R63 | insights 指纹语义与 `write-sub` 的 fail-closed 相反 → 镜像 `submission_from_best` 来源优先级，输出 `submission.selected_prediction_source`，只有选中的预测 stale 才形成 blocker。 |
| R64 | `run_all_tests.py` 的 `FAIL_PAT` 大小写不敏感扫整段输出，测试标题 `fail-closed` 导致假红 → `failure_hits()` 逐行判显式失败标记，跳过 PASS/OK/INFO/SKIP/全部通过。 |
| R65 | `_runner.py` 用 `startswith` 判写路径，`.../work_escape` 被放行；`pathlib.write_text`/`io.open`/`os.open` 绕过 `builtins.open` → `os.path.normcase + commonpath`，四个写入入口共用。 |
| R66 | `skillbridge.validate()` 用 `(out or err)` 二选一，吞掉 stderr 失败理由 → 两路合并；stdout 成功文案 + stderr FATAL 时 fail-closed。 |
| R67 | `skillbridge.submit()` 同款 `(out or err)` → 两路合并，保留 exit / confirmed / via / 直连失败回退前缀。 |

**测试方法论铁律**（贯穿全部 66 条）：
1. TDD：没有先写会红的测试，不许写生产代码。
2. 含某个词 ≠ 断言：用 `ast.walk` 找 `ast.Call`，确认真的调用了目标函数。
3. 忠实变异：每轮把 GREEN 前的字节写回，确认测试确实变红，再字节一致恢复。
4. 「测试能因错误原因通过」出现过三次：固定窗口切函数读到隔壁、`pnpm add --dry-run` 选项不存在、shell-quoting 真 `.cmd` probe 前驱动不存在的 `cmd.cmd`。
5. Windows CRLF 文件（`cli.py`、`tools.ts`、`subcheck.py`、`run_all_tests.py`、README/docs）用 Node fs 按原 EOL 边界替换，LF 锚点会 `old_string was not found`。
6. 文档数字由 `tests/readme-claims.test.ts` 与 `engine/tests/test_readme_sync.py` 双向核对；新增工具/引擎测试/CLI 子命令必须同步 README、`docs/ARCH.md`、`docs/STATUS.md`、`CHANGELOG.md`、`docs/AUDIT-FIXES.md`。

### 4.3 已知未做（接手可直接开工的待办）

1. **`npm publish` 未执行**：包已就绪，推公共注册表不可逆，需用户明确同意；发布前查证包名可用性。
2. **真实比赛端到端未跑**：422 + 95 项覆盖的是离线可验证部分；上传代理、Google 存储、Kaggle 评分轮询仍是测试替身之外。建议 `kauto run titanic --rounds 0 --yes --wait`（消耗一次提交配额，需用户点头）。
3. **面板「查排行」UX**：现在要点「查询」才发请求；可考虑回车触发或记住上次 slug。
4. **依赖 lockfile 策略未定**：`node_modules` 里 `@deepseek-ai/dsh-tools` 0.2.2-rc.2 / `cordis` 4.1.0 与声明一致，但 `package-lock.json` 与 pnpm 说明并存，`pnpm-lock.yaml` 未入库 —— 换机器无法逐字复现。
5. **视觉确认需用户刷新窗口**：面板已通过 46 项契约与新增布局/透明背景/无边框测试；宿主 Web GUI 裸地址报 `dsh web authentication required`，无法直接检查运行时 DOM。`lib/client.js` 更新后用户需刷新窗口；最新截图仍有旧边框反馈时，先确认加载的是 HEAD `777e158` 对应产物。

---

## 5. 四个静默失败类别（本项目最贵的教训）

| 类 | 机制 | 例子 | 检测手段 |
|---|---|---|---|
| A | 配置读不到（界面有旋钮，代码没接线） | `KAUTO_LLM_PROVIDER` 从未读取、上传代理没传给 pip、`--force` 引擎不存在 | 静态核对两侧契约（`test_tool_cli_parity.py`、pipArgs 单测）。运行期发现不了 |
| B | 返回值少说了什么（做了但没说清） | 轮数被夹紧不说、缓存命中不标注、`fromRun` 失败丢 steps、超时描述差 7.5 倍 | 断言返回值含那条信息（`rounds.requested/effective`、`cached_age_seconds` 等） |
| C | 一套信息两套视图（同一事实两处不一致） | OAuth token 桥接忽略、两条 validate 判据不同、面板与工具各一条路径 | 找同一事实所有读取点，断言走同一个源 —— **只能改架构** |
| D | 环境差异（开发机永远是对的） | `spawn('pnpm.cmd')` EINVAL、`shell:true` 吃掉 `^`、`meta.json` 绝对路径、`PACKAGE_ROOT` 只在安装后成立 | 在真实形态下跑（`install-shape.test.ts` 真 pack、`shell-quoting.test.ts` 真 spawn、`pack-contents.test.ts` 读 npm 清单） |

**元教训**：把 D 当 A 查，会在仓库里反复看代码，而答案只在换一个环境跑一次时出现。

---

## 6. 最常踩的坑（改代码前先读）

| 现象 | 真因 / 处理 |
|---|---|
| 改了代码不生效 | `python -m` 把 cwd 放进 `sys.path[0]`，加载了别的 checkout 的引擎 → `runner.ts` 固定 `cwd = engineDir` |
| 装了依赖还 ModuleNotFound | `findPython` 拿到 PATH 上的裸 python；venv 里那个才对 |
| 面板静默消失 | `cordis.patch.yml` 的 `name` ≠ `package.json` 的 `name` |
| 夹具在别人机器失效 | `meta.json` 存绝对路径 → `load_work()` 无条件校正 `work_dir` |
| 测试污染真实数据 | `KAUTO_ROOT` 重定向失效（同上） |
| pip 挂在 PyPI | 系统代理破坏 TLS → Windows 总是显式 `--proxy`（有值用值，无值空串） |
| Windows 一键装失败 | `.cmd` 不能直接 spawn（需 `shell:true`），加了 shell 又要防 `^` 被吃 → `quoteForCmd` |
| `.gitignore` 否定规则失效 | `work/` 整目录忽略后 git 不递归；需 `work/**` → `!work/*/` → `!work/*/<file>` |
| 官方页读不到 | `evaluation_page()` 返回 `{text:"", error}` 而不是抛异常，不该阻断建模 |
| 测试布局差异 | `tests/_layout_guard.py` 目标不存在时 exit 77 SKIP；`run_all_tests.py` 认识 77 |
| 面板与工具两条路径 | 只有 `invoke` 有锁；新面板动作先问「要和哪个工具串行」 |
| PowerShell here-string | `@"..."@` 吃掉反引号；中文 + 反引号用 write 工具或文件拼接 |

---

## 7. 交接时的清理记录（2026-11-21）

### 7.1 已删除（无用临时产物）

| 位置 | 内容 | 理由 |
|---|---|---|
| `D:/mumu/_*.log`、`_*.py`（探针/调试）、`_*.bak`、`_*.txt`、`_*.json` | 约 140 个 R54–R67 轮次的过程日志、变异备份、探针脚本 | 已由 `docs/AUDIT-FIXES.md` 与 `CHANGELOG.md` 沉淀结论，原始数据无复用价值 |
| `D:/mumu/dsh-yuan-kaggle-auto/.dsh-fix-backup-20261108/` | 5 个源码旧副本（164K） | 调试期备份，修复早已入库 |
| `D:/mumu/dsh-yuan-kaggle-auto/engine/.tmp-smoke/` | 演练临时产物（156K） | 每次演练重建，测试不依赖 |
| `D:/mumu/dsh-yuan-kaggle-auto/engine/titanic.zip` | 真实比赛下载产物（340K） | CHANGELOG 已记录移除；真实数据不该随包 |
| `D:/mumu/dsh-yuan-kaggle-auto/work/` | 从仓库根误跑测试留下的候选产物（120K） | 正确位置是 `engine/work/`，根下这一份是误产物 |
| `D:/mumu/dsh-yuan-kaggle-auto/helper/` | 空目录 | 无任何引用 |
| `__pycache__/` × 4 | Python 字节码缓存 | 可再生 |

### 7.2 特意保留（看似垃圾，实为依赖）

| 位置 | 为什么保留 |
|---|---|
| `engine/work/`（2.5M） | 测试夹具的已准备产物（demo-comp / dirty-comp / lz-comp / mc-comp），`test_sandbox.py`、`test_rowcontract.py` 等直接读它 |
| `engine/data/titanic/` | 当前结构化的真实数据位置（34K） |
| `engine/vendor/`（932K） | 可选 kaggle-skill 桥接的上游克隆，`test_submit_paths.py` 依赖；文档有引用 |
| `lib/`（256K） | 插件实际加载的构建产物，`src/` 改动必须 `pnpm build` 才生效 |
| `node_modules/`（223M）、`package-lock.json`、`pnpm-lock.yaml` | 依赖树与 lockfile，重装昂贵；lockfile 策略见 §4.3 |
| `docs/archive/`、`docs/superpowers/` | 历史路线图与 R62 的设计/计划文档 |
| `D:/mumu/_archive-2026-11/` | 用户的人工归档（tgz、截图），不是临时日志 |
| `D:/mumu/_ego_src/`（126M） | ego 浏览器源码克隆，非本轮清理范围，保留待用户决定 |

> 清理原则：**只删可由测试或构建再生的过程产物；不删任何测试直接读取的夹具、用户数据或人工归档。**

---

## 8. 提交前验证清单（必跑）

```bash
cd D:/mumu/dsh-yuan-kaggle-auto
npx tsc -p tsconfig.json --noEmit        # 类型，0 错
npx vitest run                           # 50 文件 / 422 项
npm run build                            # lib/index.js + lib/client.js + lib/types/*.d.ts
cd engine
PYTHONIOENCODING=utf-8 "D:/mumu/kaggle-auto/.venv/Scripts/python.exe" run_all_tests.py   # 95 项（91 PASS + 4 SKIP）
```

文档数字核对：
```bash
cd engine && python tests/test_readme_sync.py && python tests/test_docs_sync.py
cd .. && npx vitest run tests/readme-claims.test.ts
git diff --check
```

其中 `install-shape.test.ts` 与 `pack-contents.test.ts` 会真 `npm pack`：验证「装成包之后还对不对」，是仓库内测试全绿但用户装上就坏那类问题的唯一防线。

**面板改动**额外人工确认：无 emoji、只用两档字重（400/500）、颜色全走语义变量、tab 分页、配置字段单列一行一项、quiet 控件透明且无边框、主按钮保留填充、状态行网格、reduced motion 全关、`role="alert"` 唯一。

---

## 9. 文档导航

| 想知道 | 看哪 |
|---|---|
| 5 分钟现状快照 | `docs/STATUS.md` |
| 结构与改哪里、别踩什么坑 | `docs/ARCH.md`（§4 引擎改动清单、§5.1 四类静默失败、§6 坑、§7 加东西改哪里） |
| 每轮审计怎么修、怎么验 | `docs/AUDIT-FIXES.md`（17 条 + R1–R67） |
| 每个版本改了什么 | `CHANGELOG.md` |
| 用户向功能说明 | `README.md` |
| 当初为什么这么设计（历史） | `docs/archive/kauto-ROADMAP-2026-10-31.md` |
| R62 洞察功能设计 | `docs/superpowers/specs/2026-11-15-kaggle-insights-design.md`、`docs/superpowers/plans/2026-11-15-kaggle-insights.md` |
| 第三方组件许可 | `THIRD_PARTY_NOTICES.md` |
| 本文（完整交接） | `docs/HANDOFF.md` |

---

## 10. 接手建议（按顺序）

1. 先读 §0 操作铁律；状态变更命令一律先确认，不 push。
2. 读 `docs/STATUS.md` 知道现状，再读 `docs/ARCH.md` §4/§5.1/§6，然后才动代码。
3. 新功能按 §2.3 判归属；改引擎必须写 `engine/tests/test_*.py` 并注册进 `run_all_tests.py`。
4. 新工具在 `tools.ts` `make({...})` 注册后，补 `helpPayload()` 索引，并同步 README / STATUS / ARCH / CHANGELOG 的数字（有测试双向核对）。
5. 写测试后做破坏实验：故意改坏被测逻辑，确认测试会红；变异必须只改目标判断，别留旁路赋值。
6. 四项验证全过再本地提交；提交后 `git status --short` 必须干净；**永远不 push**。
7. 修改面板后提醒用户刷新 Web GUI 窗口才能加载新 `lib/client.js`。
