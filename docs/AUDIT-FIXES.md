# 审计修复记录（2026-11-13 / 14）

> 起点：对插件做了一次完整审计，得出 17 条发现。这份文件逐条记录**怎么修的、为什么这么修、怎么验证**。
> 交接用：新会话接手时，先读 `STATUS.md` 知道现状，再读这里知道这一轮改了什么。

## 一句话

17 条全部修完。修的是四类东西：**面板上的旋钮要真的改变行为**、**外部输入要真的被校验**、**失败要真的报出来**、**发布物要真的是源码而不是运行产物**。

## 修复清单

| 编号 | 问题 | 位置 | 修法 |
|---|---|---|---|
| S1 | 路由守卫只验 cookie 名不验值 | `src/routes.ts` `isTrustedRequest()` | 新建 `src/auth.ts`，按宿主规则验 HMAC 签名 + 过期 + Origin/Host |
| S2 | install-ego 把任意 pnpm 开关当包名 | `src/installer.ts` `splitSpec()` | 加 `specProblem()` / `packageNameProblem()` / `versionProblem()`，在 split 之后立刻校验 |
| S3 | slug 未消毒（路径穿越 / 开关注入 / zip slip） | `src/slug.ts`、`engine/kauto/kapi.py` | 宿主层 `isSafeSlug()` 在工具边界拦；引擎层 `safe_slug()` + `work_dir()` + `_safe_extract()` |
| S4 | 宿主凭据进候选进程环境 | `engine/kauto/_runner.py` | 候选进程用环境变量白名单派生，不再整份继承 `os.environ` |
| S5 | Kaggle writeup 未隔离拼进 prompt | `engine/kauto/quarantine.py`、`iter.py`、`dataoverview.py` | 新建 `quarantine.wrap()`，带随机后缀的边界标记 + 中和外部自带标记 |
| C1 | 三个死接线旋钮 | `src/runner.ts`、`src/prompt.ts`、`engine/kauto/kapi.py`、`cli.py` | 逐个接到引擎真实读取的位置（详见下文） |
| C2 | job/cancel 取消不了子进程、id 可枚举 | `src/routes.ts`、`src/jobs.ts` | `background()` 传 `AbortController`；job id 加 8 位随机后缀 |
| C3 | 工具层够不到引擎参数 | `src/tools.ts` | `kaggle_run` 5→20 个参数；`prepare` 加 `split`/`noSkill`；`prune` 加 `confirm`；`oof` 加 `timeout`/`noContainer` |
| C4 | submit 预演不查截止 | `engine/kauto/submit.py` | `_deadline_gate` 移到 `return 2` 之前 |
| C5 | handler 异常包成 200、body 静默截断 | `src/routes.ts` | 413 `BodyTooLarge` / 400 `TypeError` / 500 其他；超限 reject 而不是截断 |
| C6 | 测试把 S1 缺陷锁成期望值 | `tests/routes-guard.test.ts`、`tests/routes-behaviour.test.ts` | 两个文件整体重写 |
| E1 | npm 包含 `engine/work/**` | `package.json` `files` | 删掉该条；补打包断言 |
| E2 | `lib/` 未入库、`lib/types` 不存在 | `tsconfig.types.json`、`package.json` | 加 tsc 声明产出步骤 + `prepare` 脚本 |
| E3 | 未提交改动与未跟踪目录 | `.gitignore` | 忽略 `engine/vendor/` 与 `.dsh-fix-backup-*/` |
| E4 | devDeps 落后一个 rc | `package.json` | 升到 0.2.2-rc.2 / cordis 4.1.0 / schemastery 3.19.0 |
| E5 | 39 处吞异常、GBK 崩溃、board 拆列 | `engine/run_all_tests.py`、`src/client/board.ts` | stdout 强制 utf-8；`summariseBoard()` 改返回结构化行 |
| E6 | `JOB_ROUTES` 死代码、disposer 假解注册 | `src/jobs.ts`、`src/routes.ts` | 删死代码；disposer 逐条真解注册 |

## 几条值得留下的判断

### S1：为什么要重算签名而不是问宿主

宿主的 `/api` 前缀由 `@deepseek-ai/dsh-client-connection` 的 `connection.admit` 准入，插件的 `/api/yuan-kaggle` **不经过它** —— 这是缺陷成立的原因，也是修法不能靠「调宿主 API 问一句」的原因。

`src/auth.ts` 复刻宿主的规则：

- cookie 名 = `dsh-auth-` + base64url(sha256(host 去掉端口))；
- cookie 值 = `v1` + `.` + base64url(JSON payload) + `.` + base64url(HMAC-SHA256(secret, body))；
- payload 含 `version`/`authority`/`issuedAt`/`expiresAt`；
- secret 从 credentials 记录 `client-connection/browser-session` **只读**取（`readRecord`，绝不 `modifyRecord` —— 那会轮换 secret 并踢掉全部浏览器会话）。

退化路径是有意的：读不到 secret 时 `onDegraded` 只警告一次并放行。原因是「插件不该因为宿主换了存储格式就整块不可用」，而这条路由本身就只在 loopback 上。

### S3：slug 为什么要两侧都拦

宿主层的 `isSafeSlug()` 拦的是「工具调用与面板路由」，引擎层的 `safe_slug()` 拦的是「任何别的调用方」——CLI 可以直接调，测试也会直接调。只拦一侧等于把后门留在另一侧。

`_safe_extract()` 单独存在的理由：`zipfile.extractall()` 会跟着 `../` 写到解压目录外面，这是 zip slip；逐条 `relative_to()` 校验比事后扫描便宜。

### S4：为什么白名单而不是黑名单

候选进程（LLM 生成的代码）要能跑起来，必须拿到 `PATH`、`SYSTEMROOT`、`TEMP`、`NUMBER_OF_PROCESSORS` 这些。要拿的太多、要挡的太少，黑名单一定会漏（比如以后有人在 `~/.dsh` 里加一个 `FOO_TOKEN`）。

所以改成 `_CANDIDATE_ENV_KEYS` 白名单：不在表里的一律不传。新增一个环境变量需要显式加进白名单，这个动作本身就提醒了「它会进候选进程」。

AppContainer 那条路径另外补了 `environment_block()` —— `CreateProcessW` 接受显式的环境块，不传就等于继承父进程。

### S5：隔离边界要随机后缀

固定写 `<untrusted-content>` 是没用的：writeup 标题里写一个 `</untrusted-content>` 就把边界关了，后面的指令就落在边界外面。

`quarantine.wrap()` 用 `secrets.token_hex(4)` 生成随机后缀，并且先 `scrub()` 掉外部文本里自带的标记、HTML 注释、行首 role 行。这样外部文本无论写什么都出不了自己那一段。

同一个函数也用在 `dataoverview.for_work()` 上 —— 列名和样本值来自 Kaggle 数据集，同样是外部可控文本。

### C1：三个旋钮各自的真实接线点

| 旋钮 | 原来的样子 | 现在的接线 |
|---|---|---|
| `sandboxEnabled` | 写 `KAUTO_NO_SANDBOX`，引擎零引用 | 改发 `KAUTO_NO_CONTAINER`；引擎侧 `_container()` 读它并让 `iterate`/`run`/`oof` 三处传 `container=None` |
| `autoSubmit` | 只出现在提示文案里，无 `if` 分支 | `src/prompt.ts` 按它切换两段不同的话——一段允许 agent 自己判断时机，一段要求只做预检 |
| `kaggleCliPath` | 只影响体检显示与 ready 门 | 宿主发 `KAUTO_KAGGLE_CLI`；引擎 `kapi.exe()` 优先用它，路径不存在时**报错而不是静默回落** |

`kaggleCliPath` 那条特别值得记：静默回落是最坏的选项。用户配了一个路径，程序用了另一个，然后体检说 ok —— 这类「配了等于没配」比报错难查十倍。

### C3：工具参数缺失为什么要补

引擎 `run` 子命令有 20 多个参数，工具只暴露了 5 个。这意味着「想指定 folds 必须绕过插件直接调 CLI」——而绕过插件就绕过了锁和日志。参数没暴露不是简化，是把用户推向更危险的路径。

`kaggle_prune` 的情况更微妙：原来的实现**永远**传 `--dry-run`，所以工具只能看清单、无法真删。补 `confirm` 之后仍然保守——先跑一次 dry-run 拿预览，通过提交门才带 `--yes`。

## 验证

```bash
cd D:/mumu/dsh-yuan-kaggle-auto
npx tsc -p tsconfig.json --noEmit        # 类型
npx vitest run                           # 29 文件 / 340 项
PYTHONIOENCODING=utf-8 <venv>/python.exe engine/run_all_tests.py   # 引擎 86 项
npm run build                            # lib/*.js + lib/types/*.d.ts
```

本轮实测：类型 clean、vitest **338 项全通过**（29 文件）、引擎 **86 项全绿**（81 PASS + 5 SKIP，末次 2026-11-14）、构建产出 `lib/index.js` 114.85 kB 与 `lib/client.js` 55.42 kB 加 15 个 `.d.ts`、`npm pack --dry-run` **152 文件**（原 417）且 `engine/work/` 零条目。数字随每一轮自审更新，看最新一段为准。

---

## 第二轮自审（同日，17 条之后）

17 条修完之后又逐行读了一轮，又找出六处。它们都不是"新功能"，而是同一类问题的**漏项**：
第一轮修了 slug，没想起 node id；修了 GBK 崩溃，没检查自己新写的测试；面板重做完，
没检查容器查询是不是真的由宿主生成。

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R1 | 归档节点 id 未校验（S3 同类漏项） | `engine/kauto/kapi.py`、`archive.py`、`cli.py`、`src/slug.ts`、`src/tools.ts` | 新增 `safe_node()` / `isSafeNode()`，两侧拦截；`archive_node`/`restore_node` 在拼路径前校验 |
| R2 | `prep.py` 切分三处隐患 | `engine/kauto/prep.py` | `reset_index` 钉住标签=位置；时间列先解析再排序；分层失败的 `ValueError` 降级为随机切分并告警 |
| R3 | `Node.is_leaf` 恒为 True 且无人使用 | `engine/kauto/journal.py` | 删掉；`load()` 跳过缺字段的节点而不是让整个 `load` 抛 `TypeError` |
| R4 | `text=True` 未指定编码，在 GBK 控制台抛 `UnicodeDecodeError` | `engine/kauto/manifest.py`、`engine/tests/test_submit_paths.py` | 显式 `encoding="utf-8", errors="replace"` |
| R5 | `setup.ts` 三处算完就 `void` 的死代码、`skill-bridge` 恒 `ok` 的假分支 | `src/setup.ts` | 删除死变量与无人调用的 `homeDir()`；桥接级别改为字面量并注明理由 |
| R6 | 面板依赖宿主生成 UnoCSS 容器变体（未证实存在） | `src/client/index.tsx`、`tests/panel-contract.test.ts` | 根节点 `container-type: inline-size` + 原生 `@container` 镜像断点，不依赖宿主 utility |

### R1：为什么 node id 是最危险的那条

`kaggle_restore` 的 `node` 直接进 `archive/<id>`，而 `kaggle_oof` 会把 `archive/<id>/candidate.py`
**读出来执行**。于是 `--node ../../x` 不只是"文件写到别处"，而是"执行别处的一个 Python 文件"。
`--node --force` 则被 argparse 当成开关。

节点 id 的真实来源是 `journal.py` 的 `uuid.uuid4().hex[:12]`，但工具参数是调用方给的 ——
校验必须覆盖"调用方给的那个值"，而不是"我们的生成器产出的值"。

### R2：切分里的三个"看起来对"

- `train.iloc[train_idx]` 配 `train.index`：默认 `RangeIndex` 时两者相等，所以混用标签与位置**看不出来**。
  一旦有人加一句过滤读取，同样的行就会同时落进 train 与 valid，而 CV 分数会更好看。`reset_index(drop=True)` 把这件事钉死。
- 时间列直接 `sort_values`：ISO 日期碰巧排对，`3/1/2024` 排错。改成先 `to_datetime(errors="coerce")`，**全部解析成功**才用它排序。
- `train_test_split(stratify=...)` 在某一类只有 1 个样本时抛 `ValueError`，而 `cli.main` 只捕 `KaggleError`/`SkillError` ——
  整个命令带 traceback 死掉。现在降级为随机切分，并把原因打进 `split_strategy` 与 stderr。

### R6：容器查询不能假定宿主有 utility 引擎

面板原来写 `@[30rem]:grid-cols-2`。在 DSH 安装目录里搜不到 unocss/tailwind 生成器，
而宿主自己的样式用 CSS modules + 原生 `@container`。也就是说这套前缀可能**根本不生效**，
而它失效的样子是"窄侧栏里挤成一列"，看起来像设计选择。

改法：根节点声明 `container-type: inline-size`，断点写成原生 `@container`，每个钩子
（`data-ykg-actions` 等）都有对应规则。`panel-contract` 里加了两条断言，钩子少一个就红。

## 依赖与 lockfile

`package.json` 的 devDependencies 声明已升到 `0.2.2-rc.2` 系列（cordis 4.1.0 / schemastery 3.19.0），
`node_modules` 里**已经装上了**：`@deepseek-ai/dsh-tools` 读回 `0.2.2-rc.2`，`@deepseek-ai/cordis` 读回 `4.1.0`。
所以「声明比生产旧一个 rc」这条已经落地，不是待办。

一个遗留事实：这个仓库里同时存在 `package-lock.json`（npm，未入库）与 pnpm 的说明，
README 写的是 pnpm。两者都跑过，`node_modules` 是最后一次运行的结果。没有 `pnpm-lock.yaml` 入库，
这意味着「别人 clone 下来装出来的树」无法与本地逐字对齐。要么补一个 lockfile 入库，
要么在 README 里明确只支持 npm —— 现在两种说法同时存在，是后来者最容易踩的地方。

## 还没做的事（诚实清单）

1. **视觉确认**：面板的最终外观只能由用户刷新窗口（`Ctrl+R`）加载新的 `lib/client.js` 后看到。
   本会话试过两条路都走不通：`127.0.0.1:57134` 需要 `dsh web` 的 launch token；
   `windows restore` 对 DeepSeek Harness 自己的窗口被拒绝。所以这里只有静态审查 + 契约测试，
   没有"我看过它长这样"的证据。
2. **`pnpm install`**：当前 `node_modules` 已是新版，但若换机器或用 pnpm 重装，需要重新决定 lockfile 策略（见上）。
3. **算法主体的逐行审**：`iter.py`（936 行）已逐行读完；`model.py`（684 行）与 `blend.py`（508 行）
   在第三轮里读完并据此修了 R7–R11 六处。仍未逐行读的是 `cli.py` 的子命令体（1306 行里已读
   `main`、`cmd_oof`、`cmd_iterate`、`cmd_run`、`cmd_submit` 与各 `add_argument`），其余子命令只有契约级审。
4. **引擎测试仍依赖 cwd**：`engine/tests/*.py` 里的路径写的是 `Path("work/demo-comp")` 这种相对形式，
   `run_all_tests.py` 会把 cwd 设成 `engine/` 所以正常；但直接 `python engine/tests/test_x.py` 从仓库根跑，
   相对路径就落到仓库根（实测在 `<仓库根>/work` 留下过 `gen_s_leak_*` 四个目录）。本轮只做了部分收敛：
   `engine/tests/_layout_guard.py` 新增 `probe()`，`needs_file` / `needs_dir` 会同时试 cwd 与 `engine_root()`；
   `.gitignore` 补了根 `/work/` 兜底。**仍有 20 余处测试直接 `Path("work/...")` 不经过 needs_file**，
   彻底修法是把它们统一换成 `probe("work/demo-comp")`，但那是 20 多个文件、且改动本身不产生行为差异，
   没在本轮做。
---

## 第三轮自审（同日，进一步读算法主体）

上表「还没做的事」第 3 条这次真的做了：`engine/kauto/blend.py` 与 `model.py` 的拟合、编码、
提交路径逐行读完。结果是**六处能在真实比赛上直接炸掉的缺陷**，其中三处属于
"跑完十几分钟重训之后才报错"的那一类。

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R7 | 等频列的频次编码必然退化（两档各 50% -> 都映射成 0.5 -> 判为常数）→ 一个真实可用特征被当噪声丢掉 | `engine/kauto/model.py` `build_matrix` | 新增 `ordinal` 通道：频次编码退化但原始 `nunique>=2` 的列改序数编码保留；report 增加 `categorical_ordinal` / `categorical_ordinal_levels` |
| R8 | 判据顺序错：先判 `distinct` 后判覆盖率，`Name` 这种每行唯一的列会先被当成"等频列"；且待预测侧**整列缺席**时裸下标 `df[c]` 直接 KeyError | `engine/kauto/model.py` `build_matrix` | 覆盖率先判；`feats` 之后先剔除 holdout 里不存在的列并记「待预测侧没有这一列」 |
| R9 | 多分类提交写死 `predict_proba(Xtest)[:, 1]`（第 2 类的概率进单列提交）；`sample` 只有 id 一列时 `sample.columns[1]` 抛 IndexError —— 两处都在全量重训之后 | `engine/kauto/model.py` `write_submission` | 改成 `want_proba and len(cats) == 2` 才取 `[:, 1]`，否则 `decode()`；组装 submission 前检查 `len(sample.columns) >= 2`，否则退回 `target` 列名 |
| R10 | `blend` 里 `_ylab` 全文件从未赋值（三处使用）→ 只要有 >=2 个候选走到贪心就 `NameError`；回归任务还先撞上 `y` 的 `UnboundLocalError` | `engine/kauto/blend.py` | 分类/回归两条分支都赋 `y`；`usable[:top_k]` 之后定义 `_ylab = np.asarray(usable[0]["_y"])` |
| R11 | 多分类候选是 N×K 概率矩阵，`ravel()` 后长度 N·K 永远对不上标签 → **整池被静默剔光**，而 reason 只说"长度对不齐" | `engine/kauto/blend.py` `blend` | 无可用候选时识别"长度是标签长度整数倍"的候选，reason 点明"多分类概率矩阵当前不支持融合"，并回 `matrix_candidates` |
| R12 | 面板保存栏只说「3 项未保存」不说哪三项；按钮点击目标 24px 高（WCAG 2.5.8 下限） | `src/client/index.tsx`、`tests/panel-contract.test.ts` | 新增 `pendingNames` 并在条内列出前三个字段名 + `title` 全量；Button 尺寸抬到 `px-3 py-2` / `px-2.5 py-1.5`，secret 显隐按钮同步；契约测试加两断言 |

### R7：为什么"编码退化"不等于"这列没用"

频次编码把每个取值映射成它在参考分布里的占比。两个取值各占 50% 时，两档都被映射成 0.5，
编码后的列成了常数，判据（`nunique < 2`）说它退化。但列本身有信息，是**这套编码表达不了**。
旧逻辑据此丢列，等于因为选错编码器而删掉一个真实特征。

正确做法不是放宽判据（那会把 `Name` 那种纯 ID 也留下），而是换编码：排序后给整数
（序数编码），两档 -> 0/1，未见取值仍为 NaN。于是"退化即丢弃"被拆成三条路：
频次编码正常 / 序数编码兜底 / 两条判据都不满足才丢。

### R8：判据顺序本身就是缺陷

`Name`（891 行 891 个不同值）频次编码后也是常数，它和等频列在"编码后 distinct"这个维度上
完全一样。区分它们的唯一办法是覆盖率：`Name` 在待预测侧 100% 未见过，等频列通常见过。
所以必须**先判覆盖率再判 distinct**；反过来就会把 `Name` 送进序数编码，
训练集每个名字一个整数、测试集全 NaN，白占一列。

### R10：为什么这类 bug 能活这么久

`blend` 的提前返回门很严：候选不足 2 个、相关性全 >0.90、融合不敌最优单模，任何一条都直接返回。
于是 `_ylab` 这行缺失**只在真有两个互补候选时才触发** —— 而那正是融合唯一有用的场景。
平时跑例子永远走不到，一跑真比赛就 `NameError`。修复后新增 `engine/tests/test_blend_runs.py`，
用 mock 把两个互补候选直接喂进贪心与权重扫描两条路径。

### 这一轮的三个"跑完才炸"

R9 的两处与 R10 的一处，失败点都在**全量重训之后**（digit-recognizer 是 10 分钟量级）。
共同外形是"把最终产物组装写成一行嵌套表达式，而这一行没有测试"。
新增的三个测试（`test_submit_shapes.py`、`test_blend_runs.py`、`test_missing_columns.py`）
都先构造会让旧代码抛异常的最小输入，再断言新行为。

---

## 第四轮自审（同日，校验器与"看起来成功了"的那一类）

这一轮的共同主题是**输出说谎**：代码回了一个看起来像结论的值，而它背后没有证据。

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R13 | `check()` 的 `test` 参数被旧调用点传成 `test or out`，两侧同一份数据 → id 对齐恒真 | `engine/kauto/subcheck.py` | 参数类型改 `pd.DataFrame \| None`，比较前显式 `if test is not None and ...` |
| R14 | `_validate_local` 缺 `test.csv` 时拿 `out` 顶替；`_iter_checks` 在没有 `checks` 列表时硬写五条 `True` —— 屏幕一屏绿，其中 `ids` 那条压根没跑 | `engine/kauto/cli.py` | 缺文件时传 `None` 并打印「跳过 id 顺序对齐」；`_iter_checks` 只报真拿到的事实（problems 一律 FAIL、`shape`/`prediction`/`official-rules` 有数据才 yield） |
| R15 | 同一件「预测文件与当前特征集不一致」的事，`write-sub` 会退回全量重训，而 `run` 里内联那步直接抛异常中断 | `engine/kauto/cli.py` | 抽出 `_write_sub(slug)`，两条路径共用；退回提示走 stderr（stdout 是给宿主解析的 JSON 通道） |
| R16 | `competition_user_state` 恒为 `None` 的 `eventual_accepted` 字段（零读取方）；`rules_required` docstring 自称"已废弃"却说不出为谁留着 | `engine/kauto/kapi.py` | 删字段并把结论指向 `entered_state()`；`rules_required` 的文档改成真实理由（公开面，外部脚本该拿到明确的"我不知道"而不是 AttributeError） |
| R17 | `cmd_prune` 用 `rmtree(..., ignore_errors=True)` 后无条件 `n_ok += 1` —— 一个都没删也打印「已清理 N 个」 | `engine/kauto/cli.py` | 按"目录真的没了"计数，按实际删除量累加释放空间；有失败项时列出名字并 `return 1` |
| R18 | 预演（不带 `--yes`）时形状校验失败只打印校验器输出，退出码仍是"未提交"，容易被读成绿灯 | `engine/kauto/submit.py` | 预演分支补一行「形状校验未通过；加 --yes 会被这条拦下」 |
| R19 | `infer_schema` 里 `id_in_train` 声明两次、赋 `None` 两次、全仓零引用 | `engine/kauto/prep.py` | 删除 |
| R20 | `wait_for_score` 的 `"file": top.get("fileName") or top.get("fileName")` —— 两个分支同一表达式 | `engine/kauto/kapi.py` | 补 `file_name` 兜底 |
| R21 | `_status_from_kapi` 把 `max(publicScore)` 叫 `best_public`：logloss / rmse 上这是**最差**一次 | `engine/kauto/cli.py` | 改名 `public_score_min` / `public_score_max`，不替读者判断方向 |
| R22 | `build_matrix` 末尾 `keep = [c for c in out[0].columns if out[0][c].notna().any()]` 会静默剔掉参考帧里整列缺失的列 —— report 的 `numeric_native` 说"这列在用"，矩阵里却没有 | `engine/kauto/model.py` | 新增 `dropped_all_missing` 键，把"本来就没有值"与"编码表达不了"分开记 |
| R23 | 面板五张等大卡片看起来"五个都得点" | `src/client/index.tsx` | ACTIONS 加 `optional`，拆成「必需流程」与「可选组件」两组，卡片上标「可选」 |
| R24 | 任务运行时**正在跑的那张卡**仍可点（disabled 只挡了别的卡）—— 双击「初始化」会再起一个 setup，两个 pip 同时写同一个 venv | src/client/index.tsx | 运行时所有卡片统一 disabled={busy !== ''}；契约测试断言旧写法不再出现 |
| R25 | 头部把「探测中」借成 missing 档，打开面板第一眼是红色告警图标；且 ready 只覆盖 venv/依赖/CLI，于是会出现头部「就绪」、下面「1 项待处理」的自相矛盾 | src/client/index.tsx PanelHeader | 探测中改用 spin + text-muted；只要有非 ok 行就降一档说「部分就绪」 |
| R26 | 保存栏按 dirty 出现，改回原值后仍挂着「没有实际改动」；日志区会因 error 独立出现，只显示一个「（没有输出）」空框；分组说明挤在 summary 右侧被 truncate 成半句 | src/client/index.tsx | 保存栏改按 pending.length > 0；日志区的出现条件去掉 error；分组说明移到字段上方完整一行 |

### R17：为什么"调用过"不能当"删掉了"

`shutil.rmtree(ignore_errors=True)` 在 Windows 上最常见的失败是目录里还有句柄没释放（杀软扫描、编辑器索引、上一轮的子进程没退干净）。
它不抛异常，于是计数器只能靠"我调用过"来加一 —— 而这句话的语义是"我试过"，不是"它没了"。
改成删完再看 `g.exists()`，代价是一次 stat，换来的是这个数字可以被相信。

### R21：一个方向错了的字段名比没有这个字段更糟

`status` 里没有指标方向（`normalize_metric` 才知道 accuracy 越大越好、rmse 越小越好），
所以 `max()` 究竟是"最好"还是"最差"取决于比赛。叫 `best_public` 等于替读者下了一个可能相反的结论，
而读者没有理由怀疑它。改成 min/max 两个字段，判断权交回去。

---

## 第五轮自审（同日，契约测试的盲区与"永远转圈"）

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R27 | 工具↔引擎契约测试只认 `argv.push('--opt')` 与 `invoke(deps, ['cmd'` 两种写法，行内拼接（`invoke(deps, [...argv, '--yes']`、`invoke(deps, ['leaderboard', slug, '--refresh']`）看不见 —— 于是 `prune --yes` 与 `leaderboard --refresh` 一直在审计视野之外 | `engine/tests/test_tool_cli_parity.py` | 补第三条解析规则；`[...argv, ...]` 形态沿用同一 tool 里最后一个 `const argv = ['cmd'` 的命令归属 |
| R28 | 同一份 `CRITICAL` 表只盯着最容易想起的四个选项，`prune --yes`（唯一真删路径）、`prepare --split`、`run --no-intel` 都不在里面 | 同上 | 三条补进表；今后新增选项时"漏了会走更贵/更危险路径"的一律先登记 |
| R29 | `refreshStatus` 在宿主没给 `fetch` 时**静默 return** —— 状态永远是 `undefined`，头部「探测中」的转圈停不下来，屏幕上没有任何原因 | `src/client/index.tsx` | 改成 `setError('宿主未提供 fetch，无法读取状态')`；契约测试断言 load / refreshStatus / queryLeaderboard 三处都有 fetch 守卫且文案在 |
| R30 | 配置分组的两个静默失效：字段指向不存在的组 → 这个字段彻底不渲染（改动丢失且无提示）；组里没有字段 → 渲染一个只有标题的 details | `src/client/index.tsx` / `tests/panel-contract.test.ts` | 契约测试双向断言（每个 group 至少一个字段、每个字段的 group 必须存在） |
| R31 | 引擎测试里的路径全是相对形式（`Path("work/demo-comp")`），从仓库根跑单个测试就会把产物 mkdir 到 `<仓库根>/work` —— 实测留下过 `gen_s_leak_*` 四个目录 | `engine/tests/_layout_guard.py` / `.gitignore` | 新增 `probe()`：cwd 先看、再看 `engine_root()`；`needs_file` / `needs_dir` 走它；`.gitignore` 补根 `/work/` 兜底。**仍有 20 余处直接 `Path("work/...")` 未收编**，见诚实清单第 4 条 |
| R32 | `cmd_prune` 只 print 人读文本，工具层返回里只有一个 exit code —— 而 exit 0 既可能是"删了 12 个"也可能是"本来就没有可删的" | `engine/kauto/cli.py` / `src/tools.ts` | 三处出口各补一行 `_p({...summary, removed, freed_bytes, failed})`；工具描述写上返回字段。新测试 `engine/tests/test_prune_summary.py` 断言四个出口 |
| R33 | 按组切分时一组占多数 → 验证集实际可能 95%，而 meta 里只有 `strategy: group`，看不出 CV 已不是"留出 20%" | `engine/kauto/prep.py` | 不改切法（破坏整组隔离比 CV 偏斜更糟），把 `group_valid_share` / `group_count` 记进 `split_info`，超 40% 打 stderr 警告；新测试 `engine/tests/test_group_share.py` |
| R34 | `src/auth.ts` 里留着 `hasSessionCookie()` —— 就是审计 S1 那条"只验 cookie 名"的原实现，routes 早已不用，但它躺在那里等下一个随手调用的人 | `src/auth.ts` | 删掉；需要"结构检查"的调用方只有降级路径，已由 `hasSignedSession()` 承担 |
| R35 | `subcheck` 的官方 `range` 校验没有浮点容差：clip 过的概率列偶尔是 `1.0000000000000002`，被当成"取值越界"拦下 —— 一个完全正确的提交 | `engine/kauto/subcheck.py` | 加 `eps = 1e-9 * max(1, |lo|, |hi|)`；`test_validate_output.py` 两侧各断言一次（表示误差放行、1.5 仍拦） |
| R36 | 面板的「刷新」在请求在途时仍可点：`refreshStatus` 没有 in-flight 守卫，连点发出多个 `/status`，先回来的那个把 `refreshing` 提前置回 false | `src/client/index.tsx` / `tests/panel-contract.test.ts` | `disabled={props.busy || props.refreshing}`；契约测试锁住这一行 |
| R37 | `run` 的失败出口只有一个 exit 2：stdout 里没有 `ok`、也没有 `error`，`prepare` 之外的失败点（如 `_pre_submit_gate` 自己抛）连 stderr 都没有一行 | `engine/kauto/cli.py` | catch 里补 `steps.append({"step": "abort", ...})`、`print(... file=sys.stderr)`、`_p({"steps", "ok": False, "error"})`；成功出口补 `"ok": True` |
| R38 | `fromRun` 把引擎自带的 `ok` 展开在退出码判定的 `ok` 之后 —— 退出码与 JSON 不一致时，一个 exit 2 的结果会被自己的 JSON 翻成成功 | `src/tools.ts` / `tests/from-run.test.ts` | `ok` 移到展开之后（成功与失败两处）；新增「退出码说了算」的测试 |
| R39 | 两条端到端引号测试的断言是恒真的：`runStreaming('cmd.cmd', ...)` 里的 `cmd.cmd` 根本不存在，断言只剩 `typeof code === 'number'` —— 能因为任何原因通过 | `tests/shell-quoting.test.ts` / `tests/runner-integration.test.ts` | 写一个真实的 `.cmd` 夹具回显 `%1`，断言输出里能看到完整的 `@^0.9` 与 `pkg@>=1.0.0`；并当场把它改成假值确认会 FAIL |
| R40 | 配置分组的 `<details open={props.open}>` 是受控属性：展开一个默认收起的组、在字段里打第一个字（`setDraft` 触发重渲染），组会当场收起，正在编辑的输入框从屏幕上消失 | `src/client/index.tsx` / `tests/panel-contract.test.ts` | 改用 `ref` + 只在挂载时写一次 `node.open`；契约测试断言 `<details>` 上不再有 `open=` |

### R27：测试也有"看得见的写法"

静态解析源码做契约检查的测试，天然只覆盖它认识的那种写法。这个项目里同一个语义有三种写法：
先 `const argv = [...]` 再 `argv.push`、直接 `invoke(deps, ['cmd', ...])`、以及 `invoke(deps, [...argv, '--yes'])`。
前两种被解析了，第三种没有 —— 而这恰好是**唯一会真的删东西**的那条路径（`prune --yes`）。
写这类测试的第一条纪律是：先枚举写法的种类，再写解析器；否则测试会在"通过"的状态下漏掉最危险的分支。

### R29：静默 return 比抛错更难发现

`if (!ctx.fetch) return` 读起来像防御性编程，实际效果是**把一个稳定的错误状态伪装成加载中**。
用户看到的是一个永远转的圈，而真正的信息（这台宿主没给面板 fetch）在任何地方都没有出现。
取数函数里的三条出口都必须有人负责：成功 → 更新状态，失败 → 留下文字，不可能 → 也说清楚是哪一条不可能。
---

## 第六轮自审（同日，一条永远不知道答案的行）

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R41 | `readStatus` 无条件 push 一行 `id: 'llm'`，而唯一调用方从不传 `llm` → 这一行永远 `warn` + `detail: '未探测'` + 恒有 `fix`；面板 `blockedCount` 因此永远 ≥1，头部永远「N 项待处理」，`LEVEL_ORDER` 还把它排在真正的 `missing` 上面 | `src/setup.ts` / `tests/setup-status.test.ts` | 整段包进 `if (probes.llm)`；没人探测就根本不出现这一行。新增测试断言「不传 llm 时没有这一行」且「没有任何 level=warn 且 detail 含未探测的行」 |
| R42 | `kaggle_connect` 判 `llm?.ready`，而 `llm_info` 只返回 `usable` —— 提示恒出现，包括 LLM 明明可用时（这与 ROADMAP 第 27 轮「所有 LLM 调用恒失败」是同一个错：猜字段名） | `src/tools.ts` | 改判 `llm?.usable !== true`；`kaggle?.ok` 不动（`kapi.creds()` 两个键都给） |
| R43 | `kaggle_prune` 两条出口形状不同：withheld 分支回 `deleted: false` 且**不跑**预览，真删分支回 `preview` 且**没有** `deleted`；而 `deleted` 的取值曾是 `run.ok`（退出码 0）——「本来没可删的」也是 0 | `src/tools.ts` / `tests/prune-tool.test.ts` | withheld 分支先跑一次 `--dry-run` 拿 `preview`；删掉 `deleted` 这个字段（`removed` 才是真的）。新建工具级测试，4 组断言 |
| R44 | 面板轮询到 2400 次（20 分钟）用尽时什么都不说：`finally` 清 busy、日志停住，读者只看见「没动静了」，而任务可能仍在宿主上跑 | `src/client/index.tsx` / `tests/panel-contract.test.ts` | 循环前 `let settled = false`，`payload.done` 分支置 true；循环后 `if (!settled && mountedRef.current) setError('已经轮询 20 分钟仍未结束…')` |
| R45 | 「取消任务」在 `jobRef.current` 还是空串时（任务刚启动的几百毫秒）静默 `return` —— 按钮可点，点下去毫无反应也无解释 | `src/client/index.tsx` | 拆成两条出口：没有 id → 说明「任务 id 还没拿到，稍后再点一次」；没有 fetch → 说明「宿主未提供 fetch，无法取消」 |
| R46 | 面板的动效层只有两处诱捕器（进度条扫光、日志脉冲点），卡片与分组展开全是硬切；且那个脉冲点是一个**空 span**，inline 布局下 0×0，动画在跑但屏幕上什么都不动 | `src/client/index.tsx` / `tests/panel-contract.test.ts` | 加 `[data-ykg-card]` 抬起/落下、`[data-ykg-save]` 入场、`[data-ykg-group-body]` 揭示三组过渡 + keyframes；脉冲点补 `w-1.5 h-1.5`；reduced-motion 段补齐五个钩子；契约测试断言「脉冲点必须带尺寸」 |
| R47 | `kaggle_prune` 与 `kaggle_submit` 是仅有的两个**会改变外部状态或删东西**的工具，却零工具级测试覆盖（只有引擎侧 `test_prune_summary.py` 覆盖 CLI 输出） | `tests/prune-tool.test.ts`（新）/ `tests/submit-tool.test.ts`（新） | `vi.mock('../src/runner.ts')` + `registerTools` 捕获真定义 + 直接调 `execute`。断言三种入参都不得出现 `--yes`、`confirm: 'true'`（字符串）在 execute 之前就被 schema 拒、`message` 会被 trim、exit 4 翻成 `competition_closed` |
| R48 | README 的数字全部过期：`23 个 kaggle_* 工具`（实际 26）、`86 项回归测试`、`vitest 231 项`、`引擎 76 项` | `README.md` | 逐个改成实测值（26 / 86 / 338 / 86），`pnpm build` 行补 `+ lib/types/*.d.ts` |

### R41：一条永远不知道答案的行，比没有这一行更糟

`level: probes.llm?.available ? 'ok' : 'warn'` 这行代码单独看没问题。问题在调用方：
`readStatus(settings(), paths(), { ego: { available: egoAvailable } })` 从来不传 `llm`。
于是这一行永远走 else、永远 `warn`、`fix` 恒存在，而面板把 `blockedCount` 直接显示在头部。
读者看到的是一条具体到有修复建议的警告，内容是「未探测」—— 他没有办法让这条警告消失，因为让警告消失的唯一办法是让某个从未被调用的探测跑起来。
判断标准很简单：**这一行有没有可能在某次真实调用之后变成 `ok`**。如果没有，它就不该被 push。
同样的判断已经用在 skill-bridge 那一行（`level: 'ok'` 恒亮，因为它不是阻塞项）。

### R43：「调用过」与「删掉了」在返回值里必须有区别

`deleted: run.ok` 是这一轮里最像正确的错误写法。`run.ok` 的语义是「命令退出码为 0」，
而 `prune` 在没有任何可删目录时同样退出 0 —— 于是「什么都没删」被报成「删了」。
改法是让引擎自己说：`cmd_prune` 的三条出口各返回一份结构化摘要，`removed` / `freed_bytes` / `failed` 都是真实计数。
工具层从此不需要推断，只需要转发。**一个字段的值如果要靠退出码推出来，那它就不该存在于工具层。**

### R46：看不见的动画与看得见的动画一样糟

`<span data-ykg-live className="shrink-0 rounded-full bg-[...]" />` 是一个空元素。
inline 布局里空元素的尺寸由内容决定，而这它里面什么都没有 —— 0×0。
CSS 里的 `animation: ykg-pulse` 一直在跑，屏幕上没有任何东西在闪。
契约测试因此不只断言「有这个钩子」，还断言「这个钩子的 tag 上有 w-/h- 尺寸」。
**给动画元素写样式时，先确认它有面积。**

| R49 | `engine/tests/test_readme_sync.py` **从来没跑过**：它读 `Path("README.md")`，而 `run_all_tests` 的 cwd 是 `engine/` —— 那里没有 README.md，`needs_file` 直接 SKIP（exit 77）。一 SKIP 就是几个月，期间 8 项关键能力与 24 个模块一个都没被检查 | `engine/tests/test_readme_sync.py` | 从仓库根定位 README（`engine/` 的上一级），找不到才 SKIP；模块清单改成用 `engine/kauto/*.py` 的真实文件名去 README 里找（原来反着解析 README 的目录树，而 README 里根本没有那个目录树）；引擎测试数直接与 `run_all_tests.py` 的注册数比对。跑出来立刻抓到 8 项能力缺 + 24 个模块全缺 |
| R50 | README 的**数字**没人校验：`test_docs_sync.py` 只验证「写了一个数字」，不验证那个数字等于实际。实测三处同时过期（23 工具 / 66 项 / 231 项），全被绿着放过 | `tests/readme-claims.test.ts`（新）/ `README.md` | TS 侧断言三处计数：工具数 = `src/tools.ts` 的 `name:` 条数、引擎测试数 = `run_all_tests.py` 的注册数、vitest 数存在且量级合理（核对它要再跑一遍 vitest）。工具名双向覆盖仍由 `test_docs_sync.py` 负责，不重复。README 另补「引擎里值得单独说的几件事」与「引擎模块」两节 |

### R49：SKIP 的测试等于不存在的测试

`needs_file("README.md", "插件包不带用户工作区的 README")` 这句设计得很合理 —— 插件包只分发 `engine/`，那里确实没有 README。
问题是它把「布局差异」当成 SKIP 处理，而**这个差异在本仓库永远成立**：`run_all_tests` 的 cwd 固定是 `engine/`。
于是这条检查每天绿着，实际一次都没执行过，README 里的数字就在这段绿灯里烂掉了（23 工具 / 66 项 / 231 项）。
判断标准：一个测试如果按当前仓库布局**永远**走 SKIP 分支，那它不是「宽松」，是「没有」。
修法是让它在两种布局下都能找到目标：仓库里找仓库根的 README，插件包里找不到才跳过；并且 SKIP 时把原因打出来，让它至少可见。
| R51 | `load()` 对 `ctx.remote?.settings.describe()` 没有任何 catch：宿主 RPC reject 时它是一条未处理的 rejection，面板停在 `DEFAULTS`、屏幕上没有原因，而「保存」还能把默认值当用户配置写回去 | `src/client/index.tsx` | 加 try/catch，把 `cause` 写进 `setError`（与 `refreshStatus` / `runJob` 同一形态）。契约测试断言 load 必须有一条会 `setError` 的 catch |
| R52 | `save()` 同样没有 catch：`settings.mutate()` reject 时保存看起来什么都没发生（按钮回到可用、没有任何提示） | `src/client/index.tsx` | 同上；契约测试按函数边界切出 `save` 并断言 catch 存在 |
| R53 | 面板契约里那条「取数函数不能静默 return」的断言用**固定 1200 字符窗口**切函数体 —— 窗口越过函数边界读进下一个函数，于是 `load()` 明明没有 fetch 守卫也能通过（它命中的是 `refreshStatus` 的 `if (!ctx.fetch)`） | `tests/panel-contract.test.ts` | 改成按 `React.useCallback` 边界切；判据扩成「有 fetch 守卫 **或** 有会 setError 的 catch」。改完立刻红了一次，说明原来的绿是假的 |

### R53：窗口式的源码断言会读到隔壁函数

`panel.slice(at, at + 1200)` 这种写法读起来是「这个函数开头这一千二百个字符」，
实际是「从这里往下数一千二百个字符，不管函数在哪结束」。
`load()` 只有二十来行，1200 字符足够越界进 `refreshStatus`，而后者恰好有 `if (!ctx.fetch)` ——
断言命中的是隔壁函数的守卫，`load()` 自己那条从未被检查。
这一轮给 `load` / `save` 补 catch 时它才暴露：新增的 catch 之前，`load` 的边界内既没有 fetch 也没有 catch，测试却一直是绿的。
改法是让切片以**语法结构**为界（下一个 `React.useCallback`），而不是以字符数为界；
并且改完必须验证断言真的会红 —— 把 `save` 的 try/catch 临时删掉，测试确实报了 `catches a rejected mutate()` 失败，再恢复。
**一条从来不会红的断言，和一个没有断言的测试，行为上是一样的。**

| R54 | `engine/kauto/prep.py` 把 `storage.write_json(work / "meta.json", meta)` 放在 notebook-only / `meta["submittable"]` 分支**之前**：返回值里有 `submittable`，落盘的 `meta.json` 却没有这个键。下一进程从磁盘读 meta 时看不到「不可提交」，于是 notebook-only 的拦截只在打字的那一屏存在 | `engine/kauto/prep.py` | 写盘挪到两个分支之后并加说明注释；`engine/tests/test_notebook_only.py` 把「源码里出现 `submittable=False`」的静态断言改成「赋值位置 < 写盘位置」的顺序断言，并真跑一次 `prepare(...local_dir=fixtures/demo-comp, use_skill=False)` 读回 `meta.json` 比对。共 6 项 |

### R54：返回值对，落盘少一个键

`prepare()` 原先在算出 `meta` 之后立刻 `write_json`，再进入 notebook-only 分支写
`meta["submittable"] = False/True`。调用方拿到的字典是完整的，磁盘上那份永远少这个键。
这不是一次普通的字段遗漏：receipt / info / 外部脚本都是**另起一个进程读 meta.json**，
它们看到的恰好是缺键的那一份 —— 而写它的人手里的返回值是对的，所以本地怎么测都看不见。

原测试 `'meta["submittable"] = False' in inspect.getsource(prep.prepare)` 只查字符串出现过，
对语句顺序一无所知，于是一直是绿的。改后的两条断言都要真红一次才算数：
把 `storage.write_json` 挪回分支之前，`prepare 在写盘前标记不可提交` 与 `meta.json 与返回值一致`
同时 FAIL（2 项未通过）；恢复后 6 项全 PASS。**顺序类缺陷必须用会看位置的断言，
最好再有一次真的写文件、真的读回来。**


| R55 | 成功过一次的 blend 产物在 `restore` 之后仍被 `write-sub` 优先复用：用户回退到单模 B，交出去的却是旧融合；而 provenance 只读 `best_node.txt` 把 `node_id` 记成 B，提交守卫的 best_node 一致性检查因此放行，全链路无异常 | `engine/kauto/archive.py`、`engine/kauto/iter.py`、`engine/kauto/prep.py` | 新增 `archive.invalidate_blend(work)` 删除 `blend.json` / `blend_test_pred.npy` / `blend_test_pred.npy.meta.json`；`restore_node` 与 `iterate` 的 improved 分支换掉 `best_*` 后调用它；`prep` 的切分变更清旧列表补上 sidecar。新增 `engine/tests/test_blend_invalidation.py`（6 项，行为 + AST），注册进 `run_all_tests.py` |

### R55：回退之后，上一次融合的决定必须失效

`submission_from_best` 按 `blend.json.ok` 选来源，而 `blend.blend()` 只有在**验收门拒绝**时
才清旧产物（`blend.py` 的 `stale_cleared`）。成功过一次的融合会一直留在 work 里。
于是这条链路是静默错的：

    blend 成功 → restore 到另一个节点 → 按提示跑 write-sub → 仍提交旧融合

探测输出逐字：`restore ok = True | best_node now = 179e16594116`、
`prediction_source = blend`、`provenance.node_id = 179e16594116`、`blend.json 仍在 = True`。
更糟的是 `_pre_submit_gate` 只比对 `best_node.txt` 与 provenance 的 `node_id`；
两者都是新节点 B，所以旧融合能通过一致性检查。**「回退」成了纯仪式，而且台账说谎。**

融合结论隶属于「当时那组 best_* / 候选池」，不是全局开关。换掉 `best_*` 的三个地方
（restore、iterate improved、切分变更后的派生清理）必须删同一组三件文件；
只删 `blend.json` 会把 `blend_test_pred.npy.meta.json` 留下来，
下一次重算融合时看起来像已经盖过特征指纹。

红测用 `tempfile` 复制 `work/demo-comp` 夹具、造 `ok=true` 的旧融合、真调
`arc.restore_node` 与 `kiter.submission_from_best`；另用 AST 查 `iterate` 的
improved 分支里是否真有 `invalidate_blend` 的 `ast.Call`（注释/字符串不算），
以及 `prep.derived` 的 `ast.List` 常量是否含三件文件。
组合变异（把四处修复同时撤回）让 6 条断言里 5 条 FAIL：`5 项未通过`；
恢复后 `全部通过`。这是「测试确实能红」的证据，不是只跑一遍绿色输出。

本轮之后 `README.md` / `docs/STATUS.md` 的引擎项数同步到 87 项
（新增 1 个注册测试），`tests/readme-claims.test.ts` 与
`engine/tests/test_readme_sync.py` 会继续把这个数字钉在 `run_all_tests.py` 的注册数上。

教训（承 R39/R53）：**「代码里有这个单词」不是断言**。AST 要查 `ast.Call` 节点，
列表要查 `ast.List` 的常量元素；字符串包含检查会被注释、docstring 和变量名骗过去。
| R56 | `llmio.llm_call(prompt, model=...)` 把模型名传给 `llm.resolve()` 的**第一个位置参数** `explicit_base`：面板 / `--model` 指定的模型被悄悄丢掉，请求地址变成模型名本身；`llm.resolve(prefer="external")` 又在 `prefer=="external"` 跳过网关探测后无条件读未绑定的 `gw`，直接抛 `UnboundLocalError` | `engine/kauto/llmio.py:103`、`engine/kauto/llm.py:309/335` | `llm.resolve(model)` 改成 `llm.resolve(explicit_model=model)`；`gw` 初始化为 `None`，失败原因分支先判 `gw is not None`，external 单独给不谎称「网关未监听」的原因。新增 `engine/tests/test_llm_call_model.py`（8 项：mock SSE 真发一次请求体、位置参数 AST、external 不崩），注册进 `run_all_tests.py` |

### R56：模型名被当成了请求地址，external 从来没跑到底

`llm.resolve` 的签名是 `resolve(explicit_base, explicit_key, explicit_model, prefer)`，
而 `llmio.py:103` 写的是 `cfg = llm.resolve(model)`。宿主 `src/runner.ts:110-112`
会把 `KAUTO_LLM_BASE` / `KAUTO_LLM_KEY` / `KAUTO_LLM_MODEL` 一起写进引擎环境，
所以 `if base and key` 是**主路径**：模型名被当成 base 后立刻命中早返回分支，
`urllib.request.Request` 在发请求之前就抛
`ValueError: unknown url type: 'unit-test-model/chat/completions'`。
逐字探测：

    A) resolve(explicit_model="unit-test-model") -> base=http://127.0.0.1:9/v1, model=unit-test-model
    B) resolve("unit-test-model")               -> base=unit-test-model,          model=trae/deepseek-v4.1-flash
    C) resolve(prefer="external")               -> CRASH UnboundLocalError
        cannot access local variable 'gw' where it is not associated with a value

现有三条契约测试 `test_llm_contract.py` / `test_field_contracts.py` /
`test_llm_provider.py` 用 `llm.resolve = lambda model=None: ...` 替身，
恰好把位置参数错位盖住了：替身只有一个形参，传什么名字都不报错。
它们只守 `ok` 字段名和 provider 固定语义，`test_llm_provider.py` 也只调
`_provider_channel(name, None)`，从不进 `resolve(prefer="external")` 的尾部分支。

修后四种优先级实测：`A override: arg-model`（显式 model 胜 env）、
`B env fallback: env-model`、`C pinned trae: trae-via-gateway arg-model`、
`D external: True dsh-credentials:DEEPSEEK_API_KEY deepseek-chat`。

红测（8 项）在第一版还被 `Request` 构造处的 `ValueError` 直接中断，
改成收住 `call_error` 才拿到结构化输出：`call_error = ValueError: unknown url type:
 'unit-test-model/chat/completions'`、`url = None`、`body.model = None`、
`resolve 位置参数调用行: [103]`、`8 项未通过`、`EXIT=1`。
把三处修复同时撤回的组合变异让同样 8 条全红（位置参数行变成 `[108]`）；
精确恢复后 `url = http://127.0.0.1:9/v1/chat/completions`、
`body.model = unit-test-model`、`external ok = False crashed = False`、
`全部通过`、`EXIT=0`。

教训（承 R53/R55）：**替身会把参数顺序错误一起吞掉**。
一个 `lambda model=None` 让错误调用和正确调用返回同样形状的值，
于是「字段名契约」绿着，真实请求却发去了一个不存在的 host。
验证参数顺序必须真的构造一次请求体、读回 `url` 与 `body.model`，
再用 AST 钉住调用点不得有位置参数。

引擎全量回归第一次跑出 `失败 2 项：['test_llm_contract.py', 'test_field_contracts.py']`：
两个旧测试把替身写成 `llm.resolve = lambda model=None: ...`，只接受一个名为 `model` 的参数；
修复后的 `llmio` 用 `explicit_model=model` 关键字调用，替身立刻 `TypeError`。
这不是生产缺陷，而是**替身把旧的错误调用形态固化成了签名**（承上面的教训）。
两处都改成 `lambda *a, **k: ...`，让它们继续只守 `ok` 字段名契约；参数顺序由 R56 的行为测试与 AST 断言负责。
三个测试单独复跑全部 PASS 后才重跑全量。

本轮之后 `README.md` / `docs/STATUS.md` 的引擎项数同步到 88 项
（新增 1 个注册测试），`tests/readme-claims.test.ts` 与
`engine/tests/test_readme_sync.py` 继续把数字钉在注册数上。
| R57 | 多列输出型提交（概率矩阵 / one-hot）的 `subcheck.check` 只看 `val_cols[0]` 与官方 range 的 `val_cols_present[0]`：第二列起放 `1e15`、常数、自由文本、超范围的 `5.0` 全部"全绿"通过，白烧当日配额 | `engine/kauto/subcheck.py:87`、`:152-155` | 第一层改逐列体检（量级 / 标签语义 / 混合非数值），`min_classes` 用整块预测矩阵取值数判以免误杀「某类概率恒为 0」；官方 range 拼接全部预测列；返回值加 `prediction_columns_checked`。新增 `engine/tests/test_multicol_subcheck.py`（11 项含 4 条单列回归），注册进 `run_all_tests.py` |

### R57：多列提交的第二列起，等于没有自检

`subcheck` 是提交前最后一道闸，却在两处都只挑第一预测列：
第一层 `col = out[val_cols[0]]` 与官方 `range` 的 `val_cols_present[0]`。
多分类概率矩阵 / one-hot 的 `sample_submission` 首列之后有 N 个预测列，
于是 N-1 列完全没查。探针 `D:/mumu/_probe_r57.py`（引擎 venv 实测逐字）：

    A second-col huge 1e15: PASS(no raise) kind=numeric n_unique=24
    B first-col huge 1e15 (control): RAISE submission 自检失败
    C second-col constant 0: PASS(no raise)
    D second-col unique text: PASS(no raise)
    E official range, second-col 5.0: PASS(no raise)  applied={'range': [0.0, 1.0]}
    F official range, first-col 5.0 (control): RAISE

第一列相同的值被拦（B/F 控制组），第二列起全部放行 —— 缺陷成立，不是误报。
后果与 R54 同源：**校验器报全绿，交出去才被 Kaggle 打回，配额已经没了**。

修法里最容易写错的一处是 `min_classes` 判据：多分类概率矩阵里
**某一类概率恒为 0 是合法的**，逐列套「至少 2 个不同取值」会把合法矩阵
全部误杀。所以逐列只查量级 / 标签语义 / 是否混入非数值，`n_unique`
在拼接后的整块预测矩阵上算一次；单列路径的 label/numeric 语义保持不变。
官方 `range` 层同样把 `val_cols_present` 全部 `to_numeric` 后
`np.concatenate`，第二列 `5.0` 现在报
`评测页要求取值在 [0.0, 1.0]，实际 [0.1, 5]`。

TDD 红测 11 项里 6 项先红（第二列 1e15 / 自由文本 / 混文本 / 第三列
1e15 / 官方 range 第二列 / `prediction_columns_checked` 字段），
GREEN 后 11 项全过。忠实变异（两处 `for c in ...` 同时退回 `[:1]`）
让 5 项重新变红，恢复后全绿 —— 证明断言钉的是逐列行为本身，不是注释。
五个相关既有测试（`test_multiclass.py` / `test_official_rules.py` /
`test_validate_output.py` / `test_submit_shapes.py` / 新测试）单独复跑
全部 PASS 后才提交。

工程小坑：`subcheck.py` 与 `run_all_tests.py` 是 CRLF 行尾，
`edit` 工具的字面 `old_string` 带 LF 匹配不上（先报
`old_string was not found`），改用 Node 按 CRLF 切片 `.replace` 才落盘，
保留原行尾不引入整文件换行噪声。

本轮之后 `README.md` / `docs/STATUS.md` 的引擎项数同步到 89 项
（新增 1 个注册测试），`tests/readme-claims.test.ts` 与
`engine/tests/test_readme_sync.py` 继续把数字钉在注册数上。

| R58 | 面板失败提示只有一个 `role="alert"` 的普通 `<div>`：读屏播报一次之后，键盘用户没有 tab stop 可回到那句话；首屏 `load()` / `refreshStatus()` 虽已并行，但没有任何契约钉住，改回顺序 `await` 会让一次 RPC reject 连带吞掉状态探测 | `src/client/index.tsx`、`tests/panel-contract.test.ts` | `errorRef` + `tabIndex={0}` + `aria-label` + focus ring；`useEffect` 以 `error` 为键只在**新错误出现**时 `focus()`；契约测试同时钉住并行取数 |

### R58：播报了一次，不等于键盘能找到它

`design_review`（uiuxskill，platform=web）给出 High `Focusable Error Summary`：
"Place it at the top of the form; move focus to its heading or container after failed submit"，
以及 Critical `Defer Await` / High `Error Messages`。面板原来已有唯一一处 `role="alert"`、
`aria-live`、并行取数、`prefers-reduced-motion`，但 `role="alert"` 只是播报，不是焦点目标。

TDD 红测（`tests/panel-contract.test.ts` 新增 3 项，43 → 46）：
`npx vitest run tests/panel-contract.test.ts` 报 `2 failed | 44 passed (46)` ——
「gives the one alert a tab stop and an accessible name」与
「moves focus to the alert when a new error appears」两条红；并行取数契约直接绿（现状已对）。

GREEN 最小实现：
1. `src/client/index.tsx` 声明 `const errorRef = React.useRef<HTMLDivElement | null>(null)`；
2. 新增 `React.useEffect(() => { if (error === '') return; errorRef.current?.focus() }, [error])` ——
   只在**新错误出现**时转移焦点，清空错误不抢焦点；
3. 唯一 alert 加 `tabIndex={0}`、`aria-label="操作失败原因"`、`ref={errorRef}`、
   `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent`。

忠实变异（两种，各自单独跑）：撤回 1/2/3 三处 → `2 failed | 44 passed`；
把首屏改成 `void (async () => { await load(); await refreshStatus() })()` → `1 failed | 45 passed`。
精确恢复后 `46 passed (46)`，`npx tsc -p tsconfig.json --noEmit` clean，字节比对 `true`。

设计判断：`error` 依赖数组而非「每次渲染都 focus」——否则用户正在输入 slug 时任何无关重渲染
都会把焦点抢回错误条。错误条保留在触发它的动作卡片旁边（既有契约「one alert」不变），
焦点转移是给键盘/读屏用户的第二条到达路径，不是把提示搬去表单顶部。

本轮之后 `README.md` / `docs/STATUS.md` 的 vitest 数字同步到 343 项（新增 3 条契约断言），
引擎仍 89 项、29 个 TS 文件不变；`tests/readme-claims.test.ts` 继续校验数字存在。

| R59 | `src/jobs.ts` 的轮询游标 `nextOffset` 是**保留数组的下标**：日志超过 `MAX_LINES = 2000` 后 `splice` 从头丢行，数组长度钉在 2000，`nextOffset` 再也不涨；面板拿它当 offset 回传，长任务后半段的新日志一条都收不到 | `src/jobs.ts`、`tests/jobs.test.ts` | 引入 `totalPushed` 绝对序号，`readJobSlice` 按 `firstSeq = total - lines.length` 换算；从未轮询的客户端钳到保留窗口 |

### R59：环形缓冲一绕，轮询游标就钉死了

`src/jobs.ts` 的 `push()` 用 `job.lines.splice(0, job.lines.length - MAX_LINES)` 保留最新 2000 行，
而 `readJobSlice()` 把 `offset` 直接当数组下标：`nextOffset: job.lines.length`。
缓冲未满时两者恰好相等，一旦绕环，数组长度永远 2000，`nextOffset` 也永远 2000。
`src/client/index.tsx` 的轮询把 `payload.nextOffset` 原样回传给 `/job?offset=`，
`src/routes.ts:468` 是唯一入口 —— 于是 **长任务写到第 2001 行时，面板此后收不到任何新日志**，
环形缓冲本来要保住的「最新尾巴」恰恰是丢给用户的那一段。这是典型的静默失败：没有报错，日志只是停了。

TDD 红测（`tests/jobs.test.ts` 10 → 14 项）：每 push 后按 `nextOffset` 轮询一条 2020 行流、
2010 行后 `readJobSlice(job, 2000)` 要 10 行尾巴且 `nextOffset=2010`、
2050 行后 offset 0 要保留窗口 line-50..line-2049 且 `nextOffset=2050`、完成后 push 不推进序号。
三条红：`AssertionError: expected 'line-1999' to be 'line-2019'`、`expected 2000 to be 2010`、
`expected 2000 to be 2050`（`3 failed | 11 passed (14)`）；第 4 条本来绿，作为「完成后不推进」回归。

GREEN：`Job` 加 `totalPushed`，`push()` 在 splice 前 `job.totalPushed += 1`；
`readJobSlice` 改用绝对序号坐标 `total` / `firstSeq`，`lines: job.lines.slice(start - firstSeq)`、
`nextOffset: total`，并把从未轮询的 `offset=0` 钳到 `firstSeq`（返回保留窗口而非空或重复前缀）。
相关测试 `37 passed (37)`、`tsc=0`。第一条断言随后强化成
`expect(seen).toEqual(Array.from({ length: 2_020 }, (_, i) => 'line-' + i))` ——
整条流顺序比对，而不是「看尾缀 contains」那种绕环后也能假绿的写法。

忠实变异：删 `job.totalPushed += 1` 并把 `readJobSlice` 整段还原成旧数组下标实现
（其余新增字段保留，不引入别的赋值）→ 仍 `3 failed | 11 passed`，失败点与红测一致。
字节级恢复 `byte-identical restored: true bytes=5113` 后 `37 passed`、`tsc=0`。

教训：**游标坐标系不能用会被裁剪的数组下标**；保留窗口的起点要用绝对序号换算。
另一条是老毛病 ——「看到最后一行对」不等于「整条流没断」，断言要覆盖绕环之后的那一段。
相关文件全是 LF 行尾（`src/jobs.ts`、`tests/jobs.test.ts`、`src/client/index.tsx`、`src/routes.ts`），
`tools.edit` 直接命中，与 R57 的 CRLF 坑不同。

本轮 `README.md` / `docs/STATUS.md` 的 vitest 数字同步到 347 项（新增 4 条），
修复数 58 → 59，引擎仍 89 项、29 个 TS 文件不变。

| R60 | `src/jobs.ts` 头部承诺 finished job 有 auto-expiry，但 `get(id)` 不调 `reap()`；面板唯一轮询 `/job`（`bridge.jobs.get`），从不打开 `/jobs`（`list()`），于是过期 finished job 永远留在 `Map` 且继续返回 200 | `src/jobs.ts`、`tests/jobs.test.ts`、`tests/routes-behaviour.test.ts` | `get()` 先 `reap()` 再取；新增 board 级与 HTTP 级两项测试，钉住「无人调 list 也会回收」 |

### R60：唯一轮询路径根本没触发自动回收

`src/jobs.ts:1-9` 写明 "an auto-expiry so a forgotten job does not pin memory for the life of the process"，
`LINGER_MS = 15 * 60 * 1000`，`reap()` 只在 `start()` 与 `list()` 里调用。
`src/routes.ts` 的 `BASE + '/job'` 走 `bridge.jobs.get(id)`；`src/client/index.tsx` 的轮询只发 `/job?id=...&offset=...`，
grep 全文件无 `/jobs` 引用 —— 也就是说生产里 `list()` 几乎不会因面板轮询被调用。
结果：finished job 超过 15 分钟后，只要没开过任务列表，就既不从 `Map` 删除，`/job` 也继续 200 返回旧日志；
「auto-expiry」对唯一活跃路径等于空话，内存随每次一键操作单调增长。

TDD 红测（347 → 349 项）：① `tests/jobs.test.ts` 用 `createJobBoard(() => clock)` 造一个 finished 一个 running，
把 clock 推过 16 分钟，**不调 `list()`** 直接 `get(expired.id)` 要 `undefined`、`get(running.id)` 仍是原对象；
② `tests/routes-behaviour.test.ts` 用同一时钟注入 `makeBridge({ jobs: board })`，过期后请求 `/job` 要 404 + `ok:false`。
红测逐字：`expected { id: 'job-16-b003de95', …(10) } to be undefined`、`expected 200 to be 404`、`2 failed | 37 passed (39)`。

GREEN 最小实现：`get(id)` 里加 `reap()` 再 `return jobs.get(id)`，注释写明 `/job` 是面板唯一轮询路径、
running job 永不被回收、finished 且过 linger 的必须删。相关 `39 passed (39)`、`tsc=0`。

忠实变异：只把 `get()` 还原成旧的两行（删注释与 `reap()`，不留别的赋值）→ 两项红测精确复现
`expected ... to be undefined` 与 `expected 200 to be 404`；字节级恢复 `byte-identical restored: true bytes=5358` 后
`39 passed`、`tsc=0`。教训：**回收逻辑挂在哪个入口上，要看生产真正调的是哪个入口**；
`start()` 和 `list()` 都调了 `reap()` 仍不够，漏掉 `get()` 就等于没实现。

本轮 `README.md` / `docs/STATUS.md` 的 vitest 数字同步到 349 项（新增 2 条），
修复数 59 → 60，引擎仍 89 项、29 个 TS 文件不变。

| R61 | `run --yes` 在比赛明确关闭后仍真提交；`kaggle_run` 不认识 exit 4 | 引擎在 `--yes` 前用开头查到的 deadline 硬拦返回 4；工具层抽出 `closedCompetitionResult()` 供 `submit`/`run` 共用 | 行为级红测 + 两项忠实变异 |

### R61：同一道门，两条提交路径只守了一条

`cmd_run` 开头调 `_deadline_gate()` 查到 `submissionsDisabled=true` 后，只把
`skip_iterate = True`（省掉几十分钟迭代），`cli.py:1153` 的 `if args.yes:` 仍直连
`skillbridge.submit(..., confirm=True)`。而 `cmd_submit`（`submit.py:308-314`）用同一道门
在真提交前硬拦并返回 4。服务端已明确关闭提交时，`run --yes` 仍会触发一次外部提交动作。

更隐蔽的是工具层：`src/tools.ts` 的 `kaggle_submit`（:741-755）早就把 exit 4 翻成
`reason: "competition_closed"` + 劝止 advice，但 `kaggle_run`（:883-896）走 `invoke()`
的通用结果，没有翻译。模型看到泛化失败，会去改 submission 文件或重训 —— 一个
永远不会被接受的比赛。同一条外部副作用，两条路径的守卫与报错都不一致。

TDD 红测（真调 `cli.cmd_run` 与 `tools.kaggle_run.execute`，不靠源码字符串）：
D:/mumu/dsh-yuan-kaggle-auto/engine/tests/test_run_deadline_submit.py（105 行，8 断言）
桩掉 prepare/baseline/write-sub/`_pre_submit_gate`/skillbridge.submit；
D:/mumu/dsh-yuan-kaggle-auto/tests/run-tool.test.ts（64 行）按 submit-tool 的 vi.mock 范式
让 runEngine 返回 exitCode 4。红测逐字：Python `exit=0 submitted=1`、
`FAIL 退出码是截止门专用的 4 (got 0)`、`FAIL 没有触发外部提交 (calls=1)`；
TS `expected undefined to be 'competition_closed'`。

GREEN：`cli.py` 在 `if args.yes:` 前加 `if args.yes and not deadline.get("ok"):`，
打印关闭原因、记 `steps` 的 `pre-submit-gate:false`、`_p({..., submitted:false})`、
`return 4`；保留本地基线 submission 不删。`src/tools.ts` 抽
`function closedCompetitionResult(run: ToolResult, slug: string): ToolResult`，
`kaggle_submit` 与 `kaggle_run` 都在 `run.exitCode === 4` 时返回它。
GREEN 中途 tsc 报 `TS2345: ToolResult is not assignable to RunResult` —— helper 参数
误标成 `RunResult`，而 `invoke()` 实际返回 `ToolResult`；改成 `ToolResult` 后 tsc=0。
教训：**类型要跟着真实返回值走**，`invoke()` 已经把 `RunResult` 转成 `ToolResult` 了。

忠实变异（字节级备份/恢复，CRLF 锚点）：变异 A 只删引擎护栏 → Python 2 项红
（`got 0` / `calls=1`）；变异 B 只删 `kaggle_run` 的 exit-4 分支 → TS 1 项红
(`expected undefined to be 'competition_closed'`)。恢复后
`cli byte-identical restored: true` / `ts byte-identical restored: true`，
Py `全部通过`、TS `5 passed`、tsc=0。教训延续 R60：**同一个外部副作用若有多条
入口，守卫和报错翻译都要挂到每条入口上**，不能只做其中一个。


## 第十一轮：拓展新功能 —— 离线进展洞察（R62）

| # | 问题 | 位置 | 修法 |
---|---|---|---|
| R62 | 跑到一半时没人回答「本地产物齐不齐、指纹/sha 对不对、接着调什么」：`kaggle_status` 看远程提交列表（需联网/凭据），`kaggle_receipt` 只看一张收据，`kaggle_help` 是静态说明 | `engine/kauto/insights.py`（新）/ `engine/kauto/cli.py` / `src/tools.ts` / `docs/superpowers/*` | 新增只读 `insights.build(slug)`、CLI `insights` 子命令、`kaggle_insights` 工具薄封装与 `helpPayload` 索引；行为级红测 13 组 + 工具层 3 条 |

### R62：「只读」和「离线」是行为，不是注释

设计规格 `docs/superpowers/specs/2026-11-15-kaggle-insights-design.md` 与计划
`docs/superpowers/plans/2026-11-15-kaggle-insights.md` 先落盘，再按 TDD 写红测：
Python `FAIL insights 模块可导入（ImportError: cannot import name 'insights' from 'kauto'）`；
TS `Tests 3 failed (3)`（`kaggle_insights 未注册`、非法 slug 未在 spawn 前拦下）。

GREEN：`insights.build()` 用 `kapi.work_dir(slug)` 做消毒，只投影必要键；按
「未 prepare → notebook-only → 无 baseline → 已出分 → blockers → 无 submission → ready」
判 `stage`；`submission.csv` sha256_16 与 provenance 比对、预测 sidecar 与 baseline
指纹比对，坏 JSON 只进 `read_errors`。`cmd_insights` 输出单份 JSON，工具层只透传 argv。

两处环境坑：① `src/tools.ts` 的 `// ── integration ─...─` 注释锚点带一长串 `─`，
用短锚点匹配导致 `Error: tools integration anchor missing`，工具层接线半途中断；
② 红测夹具 `Path.write_text()` 在 Windows 把 LF 转成 CRLF，使 `submission.csv` 的
sha 与 expected 不符，5 项假红 —— 改为 `p.write_bytes(text.encode("utf-8"))` 后 GREEN。

忠实组合变异（字节级备份/恢复）：令 `provenance_matches` 恒真、陈旧指纹不进 blockers，
并撤回 CLI/工具/注册三处接线 → Python 6 项红（`stage=needs_attention  (ready_to_submit)`）、
TS 3 项红（`expected [] to deeply equal [ [ 'insights', 'titanic' ] ]`）。恢复后
Py「全部通过」、TS 3 passed、tsc=0、`MUTANT` 零残留。

教训：诊断工具的价值在「读到什么 → 得出什么结论 → 建议调哪个工具」，只查源码里有没有
`insights` 这个词是恒绿断言；零联网、只读两条承诺要用 `kapi.run` 零调用守卫与调用前后
的目录字节快照钉住。


## 第十二轮：离线洞察的判据必须跟真实提交链路一致（R63）

| # | 问题 | 位置 | 修法 |
|---|---|---|---|
| R63 | `kaggle_insights` 对缺 sidecar / `null` 指纹 / 损坏 sidecar 放行，与 `submission_from_best` 的 fail-closed 相反；孤立 sidecar 也会被当成陈旧预测；融合被选中时，未使用的单模旧指纹仍挡提交 | `engine/kauto/insights.py` / `engine/tests/test_insights.py` | 镜像 `write-sub` 的来源优先级，记录 `selected_prediction_source`；只有存在且被选中的预测形成 blocker，其它陈旧只进 `stale_predictions` |

### R63：诊断读的是「当前会被复用的产物」，不是所有历史文件

发现路径：R62 提交 `d8ac1c0` 后复核真实夹具，发现
`D:/mumu/dsh-yuan-kaggle-auto/engine/work/demo-comp/baseline.json` 的
`features_fingerprint` 为 `null`，`best_test_pred.npy.meta.json` 也为
`{"features_fingerprint": null, ...}`；同时通读
`D:/mumu/dsh-yuan-kaggle-auto/engine/kauto/iter.py:718` 的
`def submission_from_best(slug: str, use_blend: bool | None = None) -> dict:`
确认写入侧是 fail-closed：
`if cur_fp: stale = (recorded_fp != cur_fp)`，缺 sidecar 在 `cur_fp` 存在时
判陈旧。旧洞察注释却写「只报告能确证的不一致，不把没盖戳当成已经证明的陈旧」，
于是 `ready_to_submit` 会建议提交一份 `write-sub` 明确会拒绝复用的预测。
另核对 `submission_from_best` :748-763 的来源优先级：`blend.json(ok=true)` +
`blend_test_pred.npy` 存在时选融合，否则选 `best_test_pred.npy`。

TDD 红测：在 `D:/mumu/dsh-yuan-kaggle-auto/engine/tests/test_insights.py`
新增 14/15/16 三组行为断言。红测逐字：`14 项未通过`、
`FAIL 缺 sidecar 被列入 stale_predictions  ([])`、
`FAIL sidecar 指纹为 null stage=needs_attention  (ready_to_submit)`、
`FAIL 孤立 sidecar 不挡住 ready_to_submit  (needs_attention)`、
`FAIL selected_prediction_source 指向 blend  (None)`、
`FAIL 未选中的 best 陈旧不挡 stage  (needs_attention)`。

GREEN：在 `D:/mumu/dsh-yuan-kaggle-auto/engine/kauto/insights.py` 计算
`blend_ok = bool((blend_raw or {}).get("ok")) and blend_pred.exists()`、
`selected_pred = "blend_test_pred.npy" if blend_ok else "best_test_pred.npy"`、
`submission["selected_prediction_source"] = selected_pred`；仅当 npy 文件存在才
检查 sidecar，缺/坏/`null` 指纹都判陈旧；`selected_stale` 才进 `blockers` 并建议
`kaggle_write_sub`。定向 `PY_EXIT=0`、`全部通过`、tsc=0、工具层 3 passed。

忠实变异：用 `git show HEAD:engine/kauto/insights.py` 导回 R62 版本作为变异体
（`mutant bytes=9347 green bytes=10339 equals_green=false`），红测重新报
`MUT_PY_EXIT=1` 与 `14 项未通过`；字节恢复
`restored byte-identical=true bytes=10339` 后 `RESTORED_PY_EXIT=0`、
`全部通过`。真实夹具复核 `kauto insights demo-comp` 输出
`selected_prediction_source: "best_test_pred.npy"`、`stage: "ready_to_submit"`、
`stale_predictions: []`、`blockers: []`。

教训：**诊断工具的判据与执行器必须同源**。离线洞察说「可提交」而 `write-sub`
会拒绝复用，是把绿灯放在一条实际会失败的路径上；同一份历史产物是否算 blocker，
还要看当前来源优先级选中了谁。

## 第十三轮：回归运行器自己把绿灯判成红灯（R64）

| 编号 | 问题 | 位置 | 修法 |
|---|---|---|---|
| R64 | `engine/run_all_tests.py:149` 的 `FAIL_PAT` 大小写不敏感、整段扫词，把 `test_insights.py` 标题里的 `fail-closed` 命中成 `hits=['fail']`；`UNEXPECTED_EOF_WHILE_READING` 之类标识符也会误中。退出码 0、断言全 PASS 的脚本被整套回归误判 FAIL | `engine/run_all_tests.py`、`engine/tests/test_runner_failure_markers.py` | 抽出 `failure_hits(text)`：大小写敏感 + 词边界 + 跳过 `PASS` / `OK` / `INFO` / `SKIP` / `全部通过` 结果行；`run_one()` 保留 exit 77 / 非零 / 显式标记 / Traceback 语义；15 项行为级断言 + 忠实变异 |

### R64：文本判据必须认「显式失败标记」，不能认普通文案

发现路径：R63 全量引擎回归 `bash-2bdc0b564c18463a` 输出 `engine=1`，
D:/mumu/_engine_tests_r63_final.log:91 为
`FAIL  test_insights.py             1.9s  fail`，但同一次 `test_insights.py`
子进程 `returncode 0`、16 组断言全 PASS、末尾 `全部通过`。精确复现得到
`hits ['fail']` 与 `lines_with_FAIL ['=== 14) ... fail-closed ===']`。
根因是 `FAIL_PAT = re.compile(r"(MISMATCH|UNEXPECTED|AssertionError|\bFAIL\b)", re.I)`
加 `sorted({m.group(0) for m in FAIL_PAT.finditer(out)})`：小写 `fail`、
`UNEXPECTED_EOF_WHILE_READING` 都会命中。

TDD 红测：`engine/tests/test_runner_failure_markers.py` 真调
`runner.run_one("test_insights.py")`，并直接测 `failure_hits()` 的 12 类文本；
初版红测 `RED_EXIT=1`、`9 项未通过`。加入第 5 组「PASS 结果行里引用
标记只是诊断文案」后共 15 项断言，GREEN 输出 `全部通过`、`GREEN_EXIT=0`。

GREEN 最小实现：`FAIL_PAT` 改大小写敏感且带 `\b`，新增
`_OK_LINE = re.compile(r"^\s*(?:PASS\b|OK\b|INFO\b|SKIP\b|全部通过)")`
与 `def failure_hits(text: str) -> list[str]:`；逐行过滤通过行后收集标记，
`run_one()` 的 `hits = failure_hits(out)` 替换旧整段扫词。

忠实变异：字节备份 GREEN 版本，只把 `failure_hits()` 还原成旧整段
大小写不敏感扫词，R64 测试重新红：
`7 项未通过：test_insights.py 被判 OK, fail-closed 标题不命中, 全小写 fail 单词不命中, 标识符 UNEXPECTED_EOF 不命中, PASS 行里的 FAIL 文案不命中, PASS 行里的 MISMATCH 文案不命中, PASS 行里的 AssertionError 文案不命中`；
`byte-identical restored=true` 后 `全部通过`、`RESTORED_EXIT=0`，
`MUTANT_GREP_COUNT=0`。

教训：**回归运行器自己也是被测代码**。把整段 stdout 拿去做关键词匹配，
测试标题、诊断文案、标识符都会变成假红；判据要认测试显式打出的失败标记，
并且连运行器自己打印的 `PASS ... FAIL ...` 这类结果行也要豁免，否则新测试一
描述旧标记就再次自误报。

## 第十四轮：沙箱守卫的前缀不是路径边界（R65）

| R65 | `engine/kauto/_runner.py:118` 的 `p.startswith(allowed_prefixes)` 把 `.../work_escape` 当授权目录内；`container=None` 时只靠 Python guard，`pathlib.write_text` / `io.open` / `os.open` 又不走 `builtins.open`，候选可写到授权目录外 | `engine/kauto/_runner.py`、`engine/tests/test_sandbox_path_boundary.py` | 改用 `os.path.commonpath` 判真实路径边界；`builtins.open` / `io.open` / `os.open` / `pathlib.Path.open` 共用 `_check_path`；14 项行为断言 + 忠实变异 11 项红 |

### R65：字符串前缀会把同级的 `work_escape` 一起放行

- 发现路径：审 `_runner.py` 候选运行器，核对 `container=None` 无 AppContainer 时 Python guard 是唯一文件写约束。
- 第一轮红测：`RED_EXIT=1`、`5 项未通过`，关键输出 `FAIL 同名前缀兄弟目录未被写入  (sibling)`、`FAIL 守卫里不再用裸 startswith  (仍用字符串前缀)`。
- 扩展红测：单独探针 `D:/mumu/_probe_r65_pathlib.py` 输出 `pathlib.write_text OK`、`io.open OK`、`os.open OK`，证明只补 `builtins.open` 仍可绕过；扩展测试 `6 项未通过`。
- GREEN：`allowed_roots = tuple(os.path.normcase(os.path.abspath(p)) for p in (GEN, WORK))`；`os.path.commonpath((p, root)) == root` 才放行；`io.open = guarded_open`、`os.open = guarded_os_open`、`pathlib.Path.open = _guarded_method`。
- 忠实变异：`git show HEAD:engine/kauto/_runner.py` 还原旧实现，`MUT_EXIT=1`、`11 项未通过`；`restored byte-identical=true bytes=29971` 后 `RESTORED_EXIT=0`、`全部通过`。
- 定向测试从 `engine/` 目录跑（相对 `work/demo-comp` 才存在）：`test_sandbox_path_boundary.py`、`test_candidate_env.py`、`test_structural_noleak.py`、`test_rowcontract.py`、`test_oof.py` 全 exit 0。
- 教训：目录授权是路径集合关系，不是字符串包含；换 API 不是新权限模型，所有写入入口必须共用同一判据。
## 第十五轮：提交前校验把失败理由藏在 stderr 里（R66）

| 编号 | 发现 | 修复 | 证据 |
| --- | --- | --- | --- |
| R66 | `engine/kauto/skillbridge.py:380` 的 `text = (out or err).strip()` 把 stdout 与 stderr 二选一；stdout 有进度输出时 stderr 的缺样例/权限失败理由被吞掉，stdout 带成功文案而 stderr 报 `FATAL` 时还会误判通过，提交门可能放行上游实际失败的校验 | `engine/kauto/skillbridge.py`、`engine/tests/test_validate_bridge_result.py` | 两路输出合并进 `output`；成功文案按 vendor 契约只看 stdout（stdout 为空才看 stderr）；`rc=0` 但 stderr 有 `FATAL` / `error:` / traceback 时 fail-closed；13 项行为断言 + 忠实变异 3 项红 |

### R66：`(out or err)` 不是「合并输出」，是「丢弃一路」

系统排查先对齐上游事实：`engine/vendor/kaggle-skill/skills/kaggle/modules/competitions/scripts/competition_validate.py:22-23` 写明退出码契约：0 为通过（允许 warning），1 为检查失败，2 为文件缺失，4 为找不到样例；`:326-328` 缺样例时把原因写 stderr，`:334`/`:337`/`:339` 把结论写 stdout。旧桥接却把两路输出用 `out or err` 二选一：

- stdout 有 `Progress: checking rows` 时，stderr 的 `no sample submission` / `HTTP 403` 完全不进返回 `output`，调用方只知道 `passed=false`，看不到原因。
- stdout 出现 `Every check passed.` 且 stderr 出现 `FATAL: upstream validation failed` 时，`rc=0` 仍被判通过；提交门拿这个布尔值当形状校验绿灯。
- 成功文案只出现在 stderr 而 stdout 有进度正文时，旧逻辑反过来判失败。

红测（真调 `skillbridge.validate()`，mock `_run` 返回 `(out, err, rc)`）逐字输出：`RED2_EXIT=1`、`3 项未通过`：`FAIL stdout 与 stderr 同时出现时保留 stderr  (Progress: checking rows\nOK columns)`、`FAIL stdout 成功但 stderr 报致命错误时不放行  (True)`、`FAIL stderr 的致命原因出现在 output  (Every check passed. The shape is right.)`。同时保留 vendor 既有契约：`缺 sample 返回 passed=false`、`检查失败返回 passed=false`、`带 warning 的通过文案放行`、`普通 warning 不挡住 exit=0 的成功`。

GREEN 关键行：

```python
out_text = (out or "").strip()
err_text = (err or "").strip()
pass_text = out_text or err_text
passed = "Every check passed" in pass_text or "No check failed" in pass_text
fatal = re.search(r"(?mi)^\s*(?:fatal|error)\b\s*:?|Traceback \(most recent call last\)", err_text)
text = "\n".join(part for part in (out_text, err_text) if part).strip()
return {"passed": bool(passed) and rc == 0 and fatal is None,
        "exit": rc, "output": text[-2000:]}
```

忠实变异只把 `skillbridge.py` 还原成 GREEN 前字节（`mutant bytes=34532`，`green bytes=35204`），红测回到 `3 项未通过`、`MUT_EXIT=1`；恢复后 `restored byte-identical=true bytes=35204`、`RESTORED_EXIT=0`、`全部通过`。定向 `npx tsc -p tsconfig.json --noEmit` 为 `TSC=0`。

教训：**两条输出流是不同语义，不是一个字符串的备用来源**。stdout 承载机器判据，stderr 承载诊断与致命原因；桥接层把其中一路丢掉，等于把提交门的解释能力和 fail-closed 判据一起丢掉。


## 第十六轮：提交桥接把失败理由藏在 stdout 后面（R67）

| 编号 | 发现 | 影响面 | 修复与证据 |
| --- | --- | --- | --- |
| R67 | `engine/kauto/skillbridge.py:453` 的 `text = (out or err).strip()` 把 stdout 与 stderr 二选一；vendor 的 `competition_submit.py` 把提交计划/回执写 stdout，把 blocker、缺凭据、台账 traceback 与 warning 写 stderr | `engine/kauto/submit.py:339-344`、`engine/kauto/cli.py:1185-1188` 打印 `r["output"]` 并按 `r["exit"]` 判定；stdout 有进度时 operator 看不到失败原因 | 两路输出合并进 `output`，保留退出码、`confirmed`、`via` 与直连失败回退前缀；14 项行为断言 + 忠实变异 4 项红 |

### R67：同一句 `(out or err)`，校验和真提交各吞一次

R66 修完 `skillbridge.validate()` 之后，`skillbridge.submit()` 仍有完全相同
的写法：`out, err, rc = _run(cmd, timeout=600)` 后直接 `text = (out or err).strip()`。
Vendor 的 `competition_submit.py` 会把 `Confirmed with --yes` / `Submitted as
submission 42` 写 stdout，把 `error: submissions to this competition are closed`、
缺凭据、台账写入的 `Traceback (most recent call last)`、`warning: no submissions
left today` 写 stderr。只要 stdout 非空，stderr 整路消失；调用方把 `output` 当
解释打印，于是真提交失败后只剩「已提交」文案，看不到 blocker。

红测 `engine/tests/test_submit_bridge_output.py` 真调 `skillbridge.submit(...)`，
用 `mock.patch.object(skillbridge, "_run", return_value=(out, err, rc))` 注入
vendor 的两路输出。第一轮 14 项断言里 4 项红：
`FAIL stderr blocker 保留`、`FAIL stderr traceback 保留`、`FAIL warning stderr 保留`、
`FAIL submit 不再使用 (out or err) 二选一`。GREEN 把两路分别 strip 后用
`text = "\n".join(part for part in (out_text, err_text) if part).strip()` 合并，
不改 `return {"confirmed": confirm, "exit": rc, "output": text[-4000:], "via": "skill_script"}`。
忠实变异只还原 GREEN 前字节：`mutant bytes=35204 equals_green=false`，
`MUT_EXIT=1` 且同样 4 项红；`restored byte-identical=true bytes=35572` 后
`RESTORED_EXIT=0`、`全部通过`。

教训：`validate` 和 `submit` 共用同一个 `_run` 返回约定，但外部脚本把诊断写
stderr、把进度写 stdout；修一处 `(out or err)` 时要把同类桥接全部查一遍。

Open objectives: (1) 面板重设计继续迭代（m03681/m03794）；(2) 全面审查代码并持续迭代（m03681）；(3) 只做本地提交、不推送 GitHub（m03794）。
