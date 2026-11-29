# Changelog

格式遵循 [Keep a Changelog](https://keepachangelog.com/)；版本语义遵循 [SemVer](https://semver.org/)。

> **0.0.1 是第一个（也是唯一）发布的版本。** 下面的 `0.1.0` / `0.2.0` / `0.3.0` 是
> 开发期的内部里程碑记录：它们从未作为对外版本发布，对应的 git tag 已删除，现在只作为
> 「这段历史改了什么」保留在这里。请不要把它们当成已发布的版本号，也不要用版本号大小
> 判断新旧 —— 全部记录按时间从上到下排列，最新的是 0.0.1。

## [0.0.1] - 2026-11-29

### 修复（2026-11-29 代码审查，27 条）

> 这一轮是对全部 38 个未推送提交的一次独立审查（5 个正确性视角 + 清理 + 约定，按文件分片并行），
> 每条都在改动前后对着源码复现过。下面按「会让功能静默失效」到「语义不一致」排列。

- **`kaggle_prune` 永远删不掉任何东西**：引擎 `--dry-run` 是 `store_true` 且
  `default=True`，`if args.dry_run:` 在 `--yes` 之前无条件 return，于是
  `kaggle_prune({dryRun:false, confirm:true})` 只预演却回 `{ok:true, dryRun:false}`，
  报告「删成功」而磁盘未动。改为 `if args.dry_run and not args.yes:` —— 保留「默认预演」
  这个安全默认（`test_prune.py` 断言它），只让 `--yes` 覆盖。
- **任何用临时文件的候选都被判 buggy**：`_runner.py` 新增的 `os.open` 守卫覆盖了
  `tempfile.mkstemp()`，而宿主 `%TEMP%` 不在 `gen/`、`work/` 白名单内，抛
  `PermissionError` / `No usable temporary directory`；同文件注释却声称「临时目录不用管」。
  现在 `TEMP/TMP/TMPDIR` 指向 `gen/.tmp`（容器路径一并覆盖，否则 AppContainer 拿到的是
  未被授权的 `%LOCALAPPDATA%\Temp`）。
- **Kaggle CLI 故障被当成「没有比赛」**：`kapi.list_competitions` 两处
  `except KaggleError: rows = []`，使 `kauto doctor` 里解释 SSL/代理的 `except` 成为死代码、
  `entered_state()` 把网络故障说成「slug 不在列表里」。改为仅在两种格式都失败时抛出首个错误，
  并用 `csv_ok` 区分「调用成功但空结果」。
- **面板的失败/成功提示渲染在读者不在的那一页**：`role="alert"` 被移进
  `activeTab === 'start'` 分支，`notice` 只在日志页；于是在配置页保存失败、任何页刷新失败、
  任务轮询失败时屏幕上一片安静，`errorRef.focus()` 也因节点未挂载而空转。改为在页签之外
  渲染一处 alert + 一处结论行，日志页只保留「运行中」，避免重复播报。
- **`127.0.0.1.attacker.tld` 被判定为 loopback**：`isLoopbackHostname` 用前缀正则
  `/^127\./`，DNS 重绑定域名因此走通 loopback 短路 + Origin 自比；叠加降级放行即可
  自助伪造 cookie 打管理路由。改为要求真正的 IPv4 四段且首段为 127。
- **LAN 绑定时所有面板路由 401**：`bind?.host !== hostUrl.host` 拿无端口的绑定地址比带端口的
  Host，永不相等，而 `trustedHosts` 在 `src/` 中无任何写入方。改为比较 `hostname`，
  并为 `0.0.0.0` / `::` 增加「Host 必须是 IP 字面量」通道（重绑定只能用域名发起）。
- **降级路径等于「名字即凭证」**：读不到 secret 时只做结构校验就 `return true`。
  收紧为仅本机回环请求放行，其余拒绝并记录降级原因。
- **每个路由的 disposer 被丢弃**：`(options) => { server.register?.(options) }` 是块体箭头，
  `disposers` 永远为空，插件重载后旧 handler 继续用死 bridge 应答。改为透传返回值。
- **观测增量刷新冻结节点表**：服务端每次全量重读 `journal.json`/`iterate.json`，客户端却在
  增量分支用缓存覆盖 `nodes`/`trials`，新节点与最终 CV 永不出现。只合并 events。
- **观测页读的是引擎不写的目录**：路由读 `workRoot`，引擎写 `dirname(workRoot)/work`，
  自定义工作目录下面板空白且无提示。统一按引擎落点推导；测试夹具同步改成真实布局。
- **序数编码列被报成频次编码**：`cat` 同时含 ordinal 列，`categorical_freq` 与
  `baseline.json.categorical_encoded_as_freq` 因此撒谎，而这份报告正是喂给下一轮 LLM 的
  列体检。抽出 `freq_cols`。
- **`kaggle_run --target 'Survived'` 直接崩**：引擎 `run --target` 是 `type=float`（停止阈值），
  宿主 `target` 的文档语义是标签列。去掉这条错误映射。
- **续行告警被当成比赛记录**：`_parse_competition_csv` 只跳过 `Warning:` 首行，而版本告警是
  三行且第二行含逗号，`{'ref':'(installed: 1.8.4)'}` 混进列表并污染 `entered_state`。
  改为按真正的表头 `ref,` 判据整块跳过。
- **取消任务只停止了轮询**：`smoke` / `install-ego` 的任务签名没有接收 `AbortSignal`，
  点「取消」只是把 job 标完、子进程继续跑到结束并占着 `smoke` 锁。现在两者都透传 signal。
- **取消结果被当成成功**：`/job/cancel` 对未知或已结束任务返回 `{ok:true, cancelled:false}`，
  面板不读响应体就写「已请求取消」。现在区分 401 / 被拒绝 / 无可取消。
- **轮询失败原因被超时文案覆盖**：`!payload.ok` 分支 `break` 后 `settled` 仍为 false，
  紧接着被「已轮询 20 分钟」覆盖，真实原因（如 `no such job`）消失。
- **数字字段永远显示「未保存」**：编辑器写入 string，`draftFrom` 保留 number，
  严格比较恒不等；改回原值也挂着保存条。改为规范化比较。
- **日志不跟随尾部**：贴底滚动的 effect 只依赖 `log`，而 `<pre>` 只在日志页挂载，
  切回该页时停在最旧一行。依赖里加入当前页签。
- **杂项**：`slug`/`node` 正则 `$` 放行尾换行（`work/titanic\n/`）；`headerValue` 对数组只取
  `[0]` 会丢掉会话 cookie；`stripUndefined` 用 `map` 无法删除数组里的 `undefined`；
  `NO_PROXY || '*'` 在继承值时不强制哨兵；`hostModelEnv` 在 pin 了 provider 时仍注入输入框
  模型 id（跨厂商 model id 必然 400）；`journal.load` 跳过坏节点却留下孤立边并在下次
  `save()` 永久删掉它；`prune` 的 `size` 在 `try` 外会中途 traceback；路由把任意
  `TypeError` 当 400，掩盖服务端缺陷。

### 新增

- **DSH rc.5 兼容与安装升级**：最低宿主版本提升到 0.2.2-rc.5，prompt 使用 section text provider 热重载，安装器避免已装高版本被旧版本范围降级。
- **Kaggle CLI 会话旁路观测**：记录模型、effort、prompt、response、耗时与诊断到 `work/<slug>/llm_session.jsonl`；面板「观测」tab 只读展示，写入失败不影响迭代。
- **宿主模型选择同步**：引擎调用实时跟随输入框的 `agentDefaultModel.currentSelection()`，只注入模型与 effort；手动 LLM 配置仍优先。
- **OpenCode 风格设置页**：开始/状态/查排行/观测/配置/日志 tab 分页，配置字段单列一行一项。

- **离线进展洞察 `kaggle_insights` / `kauto insights <slug>`**：只读 `work/<slug>/` 的
  `meta.json` / `baseline.json` / `iterate.json` / `blend.json` / `submission.csv` /
  `submission_provenance.json` / `submission_receipt.json` 与预测指纹 sidecar，输出
  `stage`、`blockers`、`stale_predictions`、`read_errors` 和带参数的 `next_actions`。
  零联网、零写盘、零配额；单个损坏 JSON 只记 `read_errors`，不拖垮整次诊断。
  与 `kaggle_status`（远程提交列表）、`kaggle_receipt`（最近一次收据）互补。

### 修复

- **设置页布局与原生按钮方框**：注入原生 CSS 强制竖排、透明背景与无边框，避免宿主 UnoCSS 未编译 `flex-col` 和原生 `button` 默认边框；quiet 属性选择器精确匹配 `true`，主按钮填充不受影响。
- **remote.settings 严格注入报错**：改用非严格 `ctx.get("remote.settings")` 获取设置服务。
- **洞察的指纹判据与 `write-sub` 不一致**：离线洞察曾把缺 sidecar / 指纹为
  `null` / sidecar 损坏当成「没有确证的不一致」而放行，而 `write-sub` 会
  fail-closed 地拒绝复用；并且会拿未选中的单模预测旧指纹误挡融合提交。
  现在镜像 `submission_from_best` 的来源优先级，输出
  `submission.selected_prediction_source`，只有当前会复用的预测才形成
  blocker 与 `kaggle_write_sub` 建议。

- **回归运行器把普通文案判成失败**：`engine/run_all_tests.py` 旧
  `FAIL_PAT` 大小写不敏感地扫整段输出，R63 洞察测试退出码 0、16 组断言全过，
  仍因标题里的 `fail-closed` 被判 `FAIL hits=['fail']`；`UNEXPECTED_EOF_WHILE_READING`
  这类标识符也会误中。现在 `failure_hits()` 只认大小写敏感、带词边界的显式失败
  标记，并跳过 `PASS` / `OK` / `INFO` / `SKIP` / `全部通过` 结果行；退出码 77、
  非零退出码与真实 Traceback 的语义不变。

- **候选沙箱的写守卫用字符串前缀判断目录边界**：`_runner.py` 原先用
  `p.startswith(allowed_prefixes)`，授权 `.../work` 时同级的 `.../work_escape`
  也会通过；`container=None` 没有 AppContainer 时，这道 Python guard 就是唯一
  的文件守卫。并且 `pathlib.write_text` / `io.open` / `os.open` 不走 `builtins.open`，
  换个 API 即可绕过。现在按 `os.path.commonpath` 判目录边界，四个写入入口共用
  同一判据；新增行为级测试真跑候选并覆盖兄弟目录、父目录与授权目录。
- **提交前形状校验桥接不再吞掉 stderr**：`skillbridge.validate()` 原来用
  `(out or err)` 二选一：stdout 有进度输出时，stderr 里的缺样例/权限失败原因
  会消失；stdout 带成功文案而 stderr 报致命错误时还会误判通过。现在两路输出
  都进 `output`，成功文案只在 stdout（或 stdout 为空时的 stderr）中判，
  `FATAL` / `error:` / traceback 形式的 stderr 在 `rc=0` 时也 fail-closed。

- **提交桥接的失败理由不再被 stdout 吞掉**：`skillbridge.submit()` 同样用了
  `(out or err)`，vendor 的 blocker、凭据错误、台账 traceback 与 warning 写在
  stderr，而提交计划和成功回执写在 stdout；stdout 非空时 operator 看不到失败
  原因。现在两路输出都合并进 `output`，退出码、`confirmed`、`via` 与直连失败
  回退前缀保持原语义。


## 内部里程碑 0.3.0 - 2026-11-08（未发布，tag 已删除）

### 修复

- **`kaggle_receipt` 的等待上限描述与引擎差 7.5 倍**：工具描述写
  `default 120`，引擎 `--wait-timeout` 实际默认 **900 秒**。用户按两分钟
  规划等待，实际最长等十五分钟。同时 `timeoutMs: 0` 让外层完全不设上限 ——
  一次卡住的 HTTP 轮询会把工具调用钉死。现在描述点名 900，spawn 有
  `(waitTimeout + 120)` 秒的兜底（比引擎宽，让引擎自己决定超时，
  它还能为部分观测到的提交写回执），并拒绝小于 10 秒的等待。

- **演练的锁在面板与工具之间没有共享**：`kaggle_smoke` 工具取 `smoke` 锁，
  但面板路径 `bridge.smoke()` 直接调 `runEngine`，绕过了 `invoke` ——
  两条路径能同时跑。引擎给每次演练各自的 `mkdtemp` 根，所以文件不会冲突，
  但**每次演练训练 3 次 LightGBM**：面板点一次 + 模型调一次 = 翻倍开销、
  零额外信息。现在面板路径取同一个锁表，`try/finally` 释放，
  且全插件只有一个 `createLock()` 实例。

- **`kaggle_run` / `kaggle_iterate` 的轮数被静默夹紧**：`maxRounds` 上限存在是对的
  （否则模型能要求跑 50 轮、白烧一小时算力），错的是夹紧**不说出来**。
  引擎跑 4 轮、调用方要求 10 轮，返回里一个字没提 —— 一个以为自己迭代了
  10 次的模型，会基于它从未收集过的证据下结论。现在返回 `rounds.requested` /
  `rounds.effective` 与一句点名两个数字的 `roundsNote`，并说明怎么调高上限。
  新增 `planRounds()` 统一处理（`run` 允许 0 轮 = 只跑基线，`iterate` 最小 1 轮）。
- **一键安装 ego 在 Windows 上 100% 失败**：`runStreaming` 用
  `spawn('pnpm.cmd', ...)`，而 Windows 上 `.cmd` shim 不能直接 spawn ——
  实测 `spawn('pnpm.cmd', ['--version'])` 抛 `EINVAL`，且异常在进程启动前
  同步抛出，`Promise` 里的 try/catch 拦不住它，表现为整个调用崩掉。

  这意味着一键安装 ego（本插件唯一会改动用户 profile 的功能）
  **在 Windows 上从未成功过**，而在其他平台看起来一切正常。

  修法：Windows 且命令以 `.cmd` / `.bat` 结尾时加 `shell: true`，
  与用户在终端里敲命令走同一条路径。

- **回滚不清理 pnpm 装进 node_modules 的包**：undo 栈原先只登记
  `package.json` 的内容。`pnpm add` 是第一步，它成功后目录已经落在
  `node_modules/` 里；如果写 manifest 那步失败，回滚只恢复清单 ——
  于是**清单说"没装"、文件却躺在磁盘上**，用户下次安装会看到半装状态。

  修法：pnpm 成功后给 undo 栈登记删除，但**只在"装之前不存在"时登记** ——
  删掉用户本来就有的包是更严重的破坏。两个方向各有一条测试。

- **上一轮的 `shell: true` 修复引入静默装错版本**：`shell: true` 让
  `.cmd` shim 可执行，但也让 **cmd.exe 重新解析每个参数**。cmd 把 `^` 当
  转义符、`>` 当重定向，实测：

  ```
  cmd /c echo dsh-ego-browser@^0.9   →  dsh-ego-browser@0.9    （^ 被吃掉）
  cmd /c echo pkg@>=1.0.0            →  （空）                  （> 当成重定向）
  ```

  而本插件默认 `egoVersion` **就是** `^0.9`。所以上一轮"修好"的一键安装
  实际会装一个不存在的 `0.9` 版本，**并且报成功**。

  这比"装不上"更糟：装不上用户会重试，装错版本用户不会知道。

  修法：shell 分支下逐参数引号化（`quoteForCmd`），内部 `"` 转义为 `\"`，
  空参数给 `""` 防止被折叠。

  这一条值得单独记：**修一个平台的兼容问题，可能给同一平台的另一处引入
  静默错误。** 上一轮我为 `EINVAL` 加了 `shell: true` 并验证了
  "`pnpm.cmd --version` 能跑" —— 但没验证带 semver range 的参数。

- **Windows 下配了「上传代理」却没传给 pip**：`pipArgs` 的原逻辑是
  「Windows 且**没配**代理 → 加 `--proxy ''`」，配了代理就什么都不加。

  实测确认：

  ```
  win32  proxy=(none)                 -> --proxy: [""]
  win32  proxy="http://127.0.0.1:7890" -> --proxy: []        ← 配置被忽略
  ```

  后果：用户填了代理，pip 仍走那个会破坏 PyPI TLS 的**系统代理** ——
  与没填代理得到相同结果，而错误信息完全指向 PyPI 或网络。
  用户会以为"代理没配好"，实际是代码没读它。

  修法：Windows 上**总是**显式给出 `--proxy`（有值用它，无值给空串）。
  `--proxy` 能覆盖注册表里的 `ProxyEnable`/`ProxyServer`，而环境变量不能 ——
  这正是本机 TLS 失败的根因。

- **版本库里躺着真实比赛数据**：`engine/titanic.zip`（353 KB）被跟踪了好几轮，
  是某次跑真实比赛时 `prepare` 留下的下载产物，被 `git add -A` 一并提交。

  后果不只是仓库变大：**许可**（Kaggle 数据集各有自己的许可，随代码再分发
  通常不允许）、**体积**（真实比赛数据动辄几百 MB，进历史后只能靠
  filter-branch 清理）、**误导**（后来的人会以为这是夹具）。

  已从索引与工作区移除，并在 `.gitignore` 里挡住 `engine/*.zip` 与
  `engine/*.csv`（夹具在 `engine/fixtures/` 下，不受影响）。

### 测试

- **`install-engine.test.ts`（13 项）：`installEngine` 此前零覆盖**。
  它是唯一会创建 venv、跑 pip 的路径，最慢（几分钟）且失败场景最多，
  而用户看到的只有"初始化失败"。

  覆盖：无解释器时提前失败并带安装指引、**失败时点名是哪一步**
  （而不是笼统的"安装失败"）、stamp 命中时**完全不 spawn**（"秒回"的全部实现）、
  `force` 真的绕过 fast-path、lock 文件变化时复用 venv 但重装依赖、
  pip 失败时把真实报错放进 `tail`、**pip 成功但导入失败**（wheel 平台不匹配，
  最容易被误判成"装好了"）、步骤顺序与面板可渲染性。

- **`pipArgs` 的 5 条单测**：Windows 总是带 flag、配了代理就用它（本轮修复）、
  POSIX 仅在配置时加、总是从 lock 文件安装、非交互（一次卡在
  `Do you want to continue?` 的 pip 看起来像死机）。

- **两次有效破坏实验**：
  - 回退 pip 代理逻辑 → 1 项红；
  - 把 fast-path 简化成「只要 venv 存在」→ **5 项红**。

- **一次无效的破坏实验，值得记**：第一次破坏只把条件里的一行
  （`stamp.pythonVersion === ...`）换成 `true`，其余四个条件仍在，
  于是 13 项全绿。我一度以为测试无效 —— 实际是**破坏不够彻底**。
  改成把整个条件换成 `if (venvUsable)` 后立刻 5 项红。

  教训：破坏实验要破坏**整条判断**，而不是其中一行。否则会得出
  "测试没用"的错误结论。

- **`shell-quoting.test.ts`（11 项）**：8 条单测逐字符覆盖 `quoteForCmd`
  （普通 token 不加引号、caret/comparator/全部 cmd 元字符/空格/内嵌引号/
  空参数/Windows 带空格路径），2 条真实 spawn 覆盖 shell 分支
  （`pnpm.cmd --version` 证明 EINVAL 回归不再出现）。

- **两次断言修正，都因为原版"能因错误的原因通过"**：
  - 第一版用 `pnpm add ... --dry-run`，而 `--dry-run` 不是 `pnpm add` 的选项，
    命令在选项解析阶段就失败 —— spec 从未出现在输出里，`if (includes(spec))`
    于是假通过；
  - 第二版用 `pnpm add <spec>`，失败时 pnpm 的错误信息也不回显 spec。

  最终把端到端断言收敛到"shell 分支不崩"，逐字符行为交给单测 ——
  这让测试从 17 秒降到 0.5 秒，且不再依赖网络。

- 破坏实验：移除元字符检测（永不加引号）→ **6 项红**。

- **`installCompanion` 的步骤文案与实际行为不符**：写 manifest 那一步报告
  "写入 dependencies"，但 `dependencies` 是 **pnpm** 写的，这一步只补
  `dsh.profile.bundles`。若 pnpm 因 `--no-save` 或版本差异没有记录依赖，
  用户会以为这一步已经保证过。

  改为如实报告两种情形：`已在 dependencies（0.9.7）` 或
  `未出现在 dependencies —— pnpm 没有记录它，请检查 pnpm 版本`。

  这类"文案比行为承诺得更多"的缺陷，与前几轮修的"轮数静默夹紧"、
  "描述差 7.5 倍"是同一类：**不会报错，只是让人形成错误预期**。

- **`installer-success.test.ts`（7 项）：`installCompanion` 的成功路径**。
  上一轮只覆盖了回滚；这一轮补主干。

  重点断言 **`loader.create` 的入参**，因为它是"免重启生效"的唯一机制，
  而 `id` / `name` 传错会产生两种静默后果：

  - `name` 错 → Loader 用错的 specifier 去 require，插件加载不出来，
    但安装步骤里 `load.ok` 仍是 true；
  - `id` 错 → 设置面板的命名空间对不上，面板静默消失。

  覆盖的分支：

  - 完整成功：清单写入、bundles 追加、`loader.create` 收到正确的
    `id` / `name`；
  - 步骤顺序是承诺：`pnpm` < `manifest` < `load`，最后一步是 `verify`；
  - 宿主没有 loader → 仍然成功，但明确说"重启后生效"；
  - `loader.create` 抛异常 → 仍然成功（文件与清单已就位），
    说明里带上原始错误并提示重启；
  - 版本号取自 `node_modules` 里实际落地的包，而不是请求的 range；
  - 一切就绪时不调用 pnpm（避免无谓地动用户的 lockfile）；
  - `entryId` 与 `packageName` 是两个不同标识，不能混用。

- **两次破坏实验**：
  - 把 `loader.create` 的 `id` / `name` 互换 → **2 项红**；
  - 移除 `verify` 步骤 → **2 项红**。

- **一次桩不真实导致的假失败**：第一版 pnpm 桩只创建了
  `node_modules/<pkg>`，没写 `dependencies`，于是断言失败。查证真实 pnpm
  行为（`pnpm add is-number --save-exact` 之后清单里出现
  `"dependencies":{"is-number":"7.0.0"}`）后修正桩 —— 那不是产品缺陷，
  是桩没有覆盖被测代码依赖的那部分契约。

- **`kaggle_run` 失败时丢掉引擎的结构化输出**：引擎在失败路径上**同样**
  打印 JSON —— `kauto run` 某一步失败时会输出
  `{"steps": [{"step": "prepare", "ok": false, "error": "…"}]}`（实测用一个
  不存在的 slug 确认过）。而 `fromRun` 在 `ok: false` 时只截 stderr 尾部，
  把整个 JSON 丢掉。

  后果：模型只看到一段人读的文本，拿不到"哪一步失败、为什么"这个唯一的
  可分支信息 —— 而那正是它决定下一步做什么的依据。面板的 `doctor` 早就
  把 steps 逐条显示了，工具侧却一直在丢。

  现在两种结局都先展开引擎返回的对象，再叠加错误字段。顺序是刻意的：
  **结构在前、stderr 在后** —— 引擎明确给出的 `error` 不能被一段 stderr
  摘要覆盖。

  这类损失很隐蔽：工具确实返回了、`ok: false` 也是对的，
  只是**把有用的结构换成了没用的文本**。

- **`from-run.test.ts`（9 项）**：`fromRun` 是引擎输出到工具结果的唯一通道，
  此前零覆盖。覆盖：成功时透传结构、**失败时保留 `steps`**、
  同时保留一句话错误与结构化数据、回传 `exitCode`（提交门用 4、
  形状校验用 3，工具层要能分支）、无解析值时退回原始文本、
  **stderr 不得覆盖引擎明确给出的字段**、调用方 extras 最后叠加、
  裸数组不被展开成 `{0: …}`。

- **两次破坏实验**：
  - 移除结构展开（回到"只返回 stderr"的旧行为）→ **3 项红**；
  - 把结构展开挪到 `error` 之前（顺序颠倒）→ **1 项红**。

- **`invoke.test.ts`（12 项）：25 个工具的共同底座，此前零覆盖**。
  每个 `kaggle_*` 工具最终都走到 `invoke`，它负责四件事，每一件出错都
  不报错：

  | 职责 | 出错时的表现 |
  |---|---|
  | 无 Python 时前置拒绝 | 白白 spawn 一次，得到看不懂的报错 |
  | 按 slug 串行 | 同场比赛两个调用互相踩 `work/<slug>` |
  | 超时传递 | 长任务被隐性上限腰斩，看起来像"引擎慢" |
  | 锁释放 | **一次失败之后那场比赛永久卡死，后续调用只是静静等锁** |

  最后一条是本文件的核心：`try/finally` 写错的话，运行期完全没有征兆 ——
  第一次失败之后所有调用都不返回，也没有任何错误信息。

  覆盖：无解释器时不 spawn 也不占锁、同 slug 串行、不同 slug 不互相阻塞、
  显式锁键（`smoke` 没有 slug 但必须全局串行）、无需锁的命令
  （`doctor` 是诊断命令，让它排长队等于堵住排障入口）、
  **异常路径仍释放锁**、超时透传（含默认值）、`command` 回传便于溯源。

- **`createLock` 的 3 条单测**：同键排队与顺序、不同键立即通过、
  重复释放不 panic。

- **三次破坏实验**：
  - 把 `finally { release() }` 改成 `catch { throw }` → **2 项红**；
  - 忽略调用方的 `timeoutMs` → **1 项红**。

- **一条自己写的假测试，改写后才有意义**：超时那条初版写成
  `void seen; expect(result).toBeTruthy()` —— 用**错误的原因**也能通过。
  改成 `vi.doMock('../src/runner.ts')` 拦截真实调用，断言
  `calls[0].options.timeoutMs === 1000` 与默认 `30 * 60 * 1000`。

- **导出两个此前不可测的内部函数**：`invoke`、`createLock`。
  它们是全部工具的底座与并发保证，理应可测。

- **`python-candidates.test.ts`（9 项）：解释器候选顺序是一份契约**。
  四个来源的先后决定"用户填的设置到底算不算数"，任何一处排错位置，
  表现都是"我配了但没生效"，而用户无法自己诊断。

  | 顺序 | 来源 | 排错位置的后果 |
  |---|---|---|
  | 1 | 显式 `pythonPath` | 填了也没用，因为 venv 已在 |
  | 2 | `KAUTO_PYTHON` | CI / 调试用的覆盖失效 |
  | 3 | 插件自己的 venv | 用上 PATH 的裸 python，baseline 阶段炸 `ModuleNotFoundError` |
  | 4 | PATH 兜底 | — |

  覆盖：显式设置优先、env 次之且先于 venv、**venv 先于任何 PATH 候选**
  （只有 venv 里装了 pandas/lightgbm）、venv 不存在时不浪费时间探测、
  空串不产生"命令名为空"的候选、Windows 上 `py -3` 优先且只在 Windows、
  `python3` 恒先于 `python`（部分发行版上 `python` 是 2.x 别名）、
  `venvPython` / `venvKaggle` 的 Scripts 与 bin 布局差异、
  `MIN_PYTHON` 是 3.10（引擎用了 PEP 604 注解）。

- **两次破坏实验**：
  - 把 venv 排到 PATH 之后 → **2 项红**；
  - 忽略用户的 `pythonPath` → **1 项红**。

- **三次自身错误，逐个修正后才绿**：
  1. `venvPython` 从 `python.ts` 导入 —— 它实际定义在 `paths.ts`，
     `python.ts` 只内部引用、没有 re-export。从错的地方导入不报错，
     只在调用时得到 `is not a function`（已经是运行时）；
  2. `root` 写成模块级常量而 `afterEach` 会删它 —— 第二个用例起就在
     往已删除目录写文件，表现为"创建成功但 `existsSync` 为假"；
  3. `makeVenv` 按当前平台（win32）写 `Scripts/python.exe`，
     而断言按 `'linux'` 查 `bin/python` —— 必须让两者用同一个 `platform`。

  第 3 条本身说明了被测函数的一个真实约束：`pythonCandidates` 的
  `platform` 参数同时控制 venv 路径拼接与 PATH 候选，调用方必须一致地传。

- **`venv-stamp.test.ts`（20 项）：stamp 是「要不要重装依赖」的唯一判据**。
  用户每次升级插件后都会点「初始化环境」，判据错了会走向两个极端：

  - **判得过严**：无谓重跑几分钟 pip，用户以为插件坏了；
  - **判得过宽**：跳过必要的依赖更新，然后在 baseline 阶段炸在
    `ModuleNotFoundError` —— 而那时已经等了十分钟。

  三个字段各自回答一个问题，**第三个的动静最大**：

  | 字段 | 回答 | 不匹配时的动作 |
  |---|---|---|
  | `requirementsHash` | 依赖清单变了吗 | 重装依赖 |
  | `engineVersion` | 引擎布局变了吗 | 重装依赖 |
  | `pythonVersion` | 解释器换了吗 | **丢弃整个 venv 重建** |

  第三条与另外两条的区别是实质性的：解释器换了，旧 venv 里的二进制
  （lightgbm 的 `.so` / `.pyd`）与新解释器 ABI 不匹配，光重装依赖不够。

  覆盖：四个字段往返一致、目录不存在时自动创建、无 stamp 返回 undefined、
  **坏 JSON 当作不存在而不是抛异常**（半写入的文件不该让初始化崩掉）、
  缺 `requirementsHash` 或类型不对都判为无效、写出的 JSON 可读且带尾换行
  （用户可能手工打开它诊断）、三种不匹配各自触发刷新、
  `force` 能压过匹配、状态盘把过期 stamp 判为 `warn` 而非 `missing`、
  以及状态盘**不**检查 `pythonVersion`（那条由初始化流程自己拦）。

- **两次破坏实验**：
  - 移除 `requirementsHash` 校验 → **2 项红**；
  - 去掉坏 JSON 的 `catch` → **1 项红**。

- **`install-shape.test.ts`（7 项）：安装形态下的路径推导**。
  这是本项目唯一一个「只在安装后才成立、在开发机上永远看不到」的假设：

  ```ts
  PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  ```

  在仓库里它指向 checkout 根，`engine/` 就在旁边；装上后指向
  `node_modules/dsh-yuan-kaggle-auto/`，而 `engine/` 也必须在那里 ——
  否则 25 个工具全部找不到引擎，报出的还是"未初始化"这种**指向错误方向**
  的提示。

  前 17 轮全部验证都在仓库内完成，库内测试无法回答这个问题。现在真实
  `npm pack` → 解压 → 断言：`lib/index.js` 与 `engine/` 相邻、
  `engineDirectory` 落在包内、`cli.py` 存在、六个运行时必需文件齐全、
  `engine/` **没有**被塞进 `lib/`、`main` 指向 `./lib/index.js`。

- **与 `pack-contents.test.ts` 的分工**：

  | 测试 | 回答的问题 |
  |---|---|
  | `pack-contents` | 包里**有没有**这些文件 |
  | `install-shape` | 包里的文件**摆在对的位置**吗 |

  第二个才是路径推导的前提。`main` 改错、`engine/` 挪进 `lib/`、
  `files` 漏掉 `engine/kauto/*.py` —— 三种都会让推导指错一层，
  而只有第二个测试抓得到。

- **两次破坏实验**：
  - 从 `files` 去掉 `engine/kauto/*.py` → **3 项红**，报错点名
    `missing: engine/kauto/cli.py`；
  - `main` 改成 `./index.js` → 1 项红，报错 `expected './index.js' to be './lib/index.js'`。

- **真实安装形态手工验证**：把 tgz 解压到临时目录、链接四个 peer 依赖、
  真 import `lib/index.js` —— `engineDirectory` 解析到包内 `engine/`，
  `engineSourcesPresent()` 返回 `true`。

- **`repo-hygiene.test.ts`（7 项）：版本库里不该有运行产物**。
  检查 `git ls-files` 的实际输出，而不是 glob 磁盘 —— 只有前者能回答
  "有没有进库"。

  覆盖：`engine/` 根下无 zip / 无裸 csv（`prepare` 的落点）、
  `engine/work` 与 `engine/data` 下无任何文件、无 `__pycache__` / `.pyc`、
  **反面保护**（合成夹具必须仍被跟踪，否则离线演练会失去数据）、
  以及 `.gitignore` 里确实有那两条规则（光删现有文件不够，
  下一轮跑真实比赛又会生成）。

- **一次破坏实验**：造一个 `engine/digit-recognizer.zip` 强行 `git add -f`，
  测试红并精确点名 `tracked downloads: engine/digit-recognizer.zip`。

### 文档

- **`docs/ARCH.md` 补齐到当前代码状态**：引擎侧改动清单从 6 处补到 **11 处**
  （补上 `work_dir` 校正、排行榜、`smoke`、缓存、截止门），每处标注对应测试。
  新增两节维护者必须知道的约束：
  - **改引擎前必须知道的两条**：可写根只能来自 `KAUTO_ROOT`（任何按
    `__file__` 推导的地方装进 npm 包后都指向 `node_modules`）；
    包内只读资源（`fixtures/`）不能跟着可写根走，否则设了 `KAUTO_ROOT`
    就找不到夹具。
  - **两类静默失败**：这几轮修掉的缺陷大多是同一类 —— 可见的失败会自动暴露，
    静默的失败才是真问题（轮数夹紧不说明、少暴露关键选项、缓存命中不标注、
    描述与实现不符、OAuth token 被桥接忽略）。处理原则是把"我做了什么"
    和"实际发生了什么"都变成返回值的一部分。
  - 新增三个坑：`meta.json` 的绝对路径会压过 `KAUTO_ROOT`；
    面板与工具是两条代码路径（只有 `invoke` 有锁）；PowerShell here-string 吃反引号。

- **`test_docs_sync.py` 从 10 项扩到 20 项**：检查 ARCH.md 是否记录了
  全部 11 处引擎改动、"两类静默失败"章节及其三个例子、以及三个新增的坑。
  文档落后于代码正是这个测试要抓的东西 —— 这一轮它抓到自己的清单只记到 6 处。

- **`routes-behaviour.test.ts`（16 项）**：`registerRoutes` 此前从未被调用过，
  `routes-guard.test.ts` 只覆盖 `isTrustedRequest` / `readBody` 两个纯函数。
  新测试用假的 `register` 收集注册项、假的 `req`/`res` 驱动 handler，覆盖：
  10 条路由全部注册 / 无 cookie 返回 401 / 非 POST 返回 405 /
  `setup` 立刻回 jobId 而不是等安装完成 / `doctor` 把修复建议写进日志 /
  `smoke` 在引擎未就绪时**拒绝演练且不 spawn** / `smoke` 输出未覆盖项 /
  `leaderboard` 空 slug 不调引擎 / `install-skill` 回命令而不静默 clone /
  job 路由 404 与增量读取 / cancel 幂等 / **handler 抛异常仍回 JSON**
  （面板没有"路由永不响应"的错误通道）。

- **`pack-contents.test.ts`（9 项）：检查发布物而不是源码树**。
  既有两条检查都不够：

  - `manifest.test.ts` 只比对 `files` 数组里的**字符串** —— 写了
    `engine/kauto/*.py` 就算通过，哪怕磁盘上一个 `.py` 都没有；
  - 我这一轮加的 `every publish pattern actually matches files on disk`
    又只证明文件在磁盘上存在。

  两者加起来仍然回答不了"用户装到的包里到底有什么"。**实测确认过**：
  把 `engine/fixtures/**` 从 `files` 里删掉，上面两条**全都还是绿的** ——
  而 `npm pack` 已经不含夹具，「跑通演练」会在每个全新安装上失败，
  且只在用户那边失败。

  新测试直接跑 `npm pack --dry-run --json` 读 npm 自己的文件选择结果，
  断言 tarball 里有：两个 bundle、两个 manifest、≥20 个引擎模块、
  ≥50 个测试脚本、`run_all_tests.py`、`requirements.lock.txt`、
  demo-comp 的三个夹具、四份文档；并且**没有** `__pycache__` /
  `.tmp-*` / `.pyc`、没有带盘符或 `..` 的路径。

  用同样的破坏实验验证过：删掉 fixtures 后这条测试会红，
  报错直接点名 `train.csv` 缺失。


- **`manifest.test.ts` 补 4 项**：每个非通配模式都真的在磁盘上匹配到文件、
  引擎模块数与三个入口（`cli.py` / `kapi.py` / `prep.py`）、
  演练夹具三件套、不发布缓存与临时目录。

- **跨平台路径比较**：在 `manifest.test.ts` 里用 `p.endsWith('/cli.py')`
  判断引擎入口，而 Windows 的 glob 返回反斜杠 —— 这条断言会在 mac 上通过、
  在这里失败（或反过来）。改为先统一 `\` → `/` 再比较。
  写测试时自己踩了一遍，说明这类断言确实需要显式处理平台差异。

- **跨平台路径比较**：新测试里用 `p.endsWith('/cli.py')` 判断引擎入口，
  而 Windows 的 glob 返回反斜杠 —— 这条断言会在 mac 上通过、在这里失败
  （或反过来）。改为先统一 `\\` → `/` 再比较。写测试时自己踩了一遍，
  说明这类断言确实需要显式处理平台差异。
- **`setup-status.test.ts`（11 项）：`readStatus` 此前零覆盖**。
  它决定面板状态盘上的每一行、`ready` 的真假（直接控制「跑通演练」能不能点），
  以及用户对"我的环境到底缺什么"的**唯一**信息来源。
  说错了，用户会拿着错误的指引去修错的东西。

  覆盖的分支：

  - 没有 venv → `missing`（不是 `warn`）；
  - 有 venv 但 stamp 过期 → `warn`（说 `ok` 会藏住待升级，说 `missing`
    会让用户去重建已有的东西）；
  - venv + 依赖 + kaggle CLI + 新鲜 stamp → `ok` 且 `ready=true`；
  - 有 venv 但缺 lightgbm → `warn` 且 `ready=false`（pandas/numpy/sklearn
    都在，跑到 baseline 才会炸）；
  - 凭据行**从不**输出形似 token 的长串；
  - 可选的 skill 桥接永远是 `ok`（把可选组件标成警告，会教用户忽略警告）；
  - 没有 LLM → `warn` 且**明确指出确定性路径仍然可用**；
  - ego 探测结果如实反映；
  - **每个非 ok 项都必须带 `fix`** —— 这是状态盘的核心契约，少了它
    用户只知道"坏了"；
  - 回传解析后的路径供面板展示；
  - 显式 `kaggleCliPath` 优先于 venv 里的那个。

- **两次破坏实验验证测试有效**（不是只看绿）：
  - 把 `deps` 的 `warn` 改成恒 `ok` → 1 项红；
  - 把 `ready` 从「venv + 新鲜 stamp + lightgbm + kaggle CLI」简化成
    「venv 存在」→ **2 项红**。

- **`docs/ARCH.md` 的「两类静默失败」升级为四类失效机制**。
  十八轮积累的案例按"错在哪一环"重新归组，每组配自己的检测手段：

  | 类 | 特征 | 检测手段 |
  |---|---|---|
  | A 配置读不到 | 界面给了旋钮，代码没接线 | 静态核对两侧契约 |
  | B 返回值少说了什么 | 做了，但没说清 | 断言返回值含那条信息 |
  | C 一套信息两套视图 | 同一事实两处说法不同 | 强制走同一个源 |
  | D 环境差异 | 开发机上永远是对的 | 在真实形态下跑 |

  结尾加了一条元教训：**A 和 B 靠加断言就能防住，C 要改结构，D 要改测试环境**。
  十八轮里做错最多的是把 D 当成 A 去查 —— 在仓库里反复看代码，
  而答案只在换一个环境跑一次时才出现。

- `test_docs_sync.py` 相应扩到检查四类机制名与四个检测手段的测试名。

### 优化

- **排行榜缓存**：实测单次 **15.7 秒**（跨网往返 + 快照落盘），而面板上
  「查排行」是可重复的只读操作，反复点就是反复等十几秒。加按 slug 的缓存后
  实测 **17.59s → 1.81s**（约 10 倍）。TTL 默认 3 分钟（榜单会随别人提交变化，
  所以比 writeup 的 6 小时短得多），可用 `KAUTO_LEADERBOARD_TTL` 覆盖。

  - 命中缓存时结果带 `cached` 与 `cached_age_seconds`，并在摘要里注明
    「缓存：N 秒前取的」—— 否则用户会把几分钟前的名次当成实时值；
  - `--refresh` / `refresh: true` 可绕过（刚提交完要看新名次）；
  - 提交成功后自动作废该 slug 的缓存（best-effort，刷新失败不影响提交结果）；
  - 缓存损坏或写盘失败都**走网络**而不是报错 —— 缓存是加速手段，不是正确性前提。

- **工具层与引擎 CLI 参数一致性**：新增 `test_tool_cli_parity.py` 静态核对
  `cli.py` 的 argparse 与 `tools.ts` 的 argv 构造。它抓出两类真实缺陷：
  `kaggle_prepare` 传引擎不存在的 `--force`、`kaggle_archive` 传不存在的
  `--node`（两者带参数调用必然 exit 2）；以及 `kaggle_oof` 缺 `--node`
  （不带它引擎会遍历所有归档节点，每个都是完整 K 折重训）、
  `kaggle_blend` 缺 `--top-k`。

### 新增

- **`kauto smoke` / `kaggle_smoke` / 面板「跑通演练」**：用包内夹具真跑一遍
  prepare → baseline → write-sub → validate。真实读 csv、真实训练 LightGBM、
  真实写 submission、真实跑形状校验，**不联网、不提交、不消耗 Kaggle 配额**。
  报告明确列出未覆盖的三项（凭据有效性 / 上传通道可达性 / 规则是否接受），
  避免一次全绿被误读成"连 Kaggle 都通了"。

  此前面板上那个「跑冒烟」按钮只调体检函数 —— 名字叫冒烟，一个建模步骤都没跑。

- **`smoke` 的夹具定位修复**：夹具在 `engine/fixtures/`，属包内只读资源，
  不随可写根移动。首版用 `kapi.ROOT` 定位，而宿主与测试都会把
  `KAUTO_ROOT` 指到别处，于是"找夹具"跑去临时目录里找、一律报缺失。
  改为按模块位置定位，并在失败时列出包内可用夹具。

## 内部里程碑 0.2.0 - 2026-11-08（未发布，tag 已删除）

### 新增

- **`kaggle_rules` / `kauto rules`**：读比赛官方页面（评测页、规则页），
  把其中的硬约束抽成**可执行判据**（行数 / 列数 / 允许列名 / 值域）。
  写 `write-sub` 前先查，少一次返工。
- **`kaggle_leaderboard` / `kauto leaderboard`**：榜首、我的名次、奖牌线。
  这是判断"还值不值得继续迭代"的唯一依据 —— 奖牌线只有排行榜接口给。
- **面板「查排行」**：填 slug 即查，不需要轮询（一次网络往返，
  套上轮询反而让面板显得迟钝）。
- **截止门**：提交前检查比赛是否还收文件。`submissionsDisabled=true` 硬拦；
  仅截止已过给 warning（有的比赛接受迟到提交）；读不到不拦
  并提示"查不到 ≠ 已结束"。
- **`docs/ARCH.md`**：架构与维护指南，含引擎侧改动清单、5 个踩过的坑、
  "想加东西改哪里"对照表。

### 修复

- **`_run` 在桥接目录不存在时崩溃**：`cwd` 原为硬编码 `SKILL_ROOT`，
  未安装 skill 时子进程抛 `NotADirectoryError(WinError 267)` ——
  用户看到的是"引擎崩了"，而不是"这个可选组件没装"。
- **两条 `validate` 路径判据不一致**：装了桥接与没装桥接会给同一文件
  不同结论，且桥接路径反而丢了本地几条更强的检查（前导零比对、重复 id、
  取值分布）。现在本地结构校验始终跑，skill 复核作为补充，任一侧报错都拦。
- **凭据双视图**：skill 脚本只认 `KAGGLE_API_TOKEN` / `~/.kaggle/access_token`，
  不认 OAuth 的 `~/.kaggle/credentials.json`，而 CLI 认 OAuth。
  新增 `_run(extra_env=...)` 把 OAuth token **只交给那一个子进程**
  （不改本进程环境、不落盘）。

### 测试

- TypeScript **57 项**（新增真实 spawn 的 `runner-integration`，
  断言 `kauto.__file__` 落在本包内 —— 直指"不会加载别人的引擎"这条性质本身）。
- 引擎 **69 项**（新增 `test_official_rules`、`test_leaderboard_bridge`、
  `test_deadline_gate`）。

## 内部里程碑 0.1.0 - 2026-11-08（未发布，tag 已删除）

首次发布。把一个本地 CLI 流水线封装成可安装的 DSH 插件。

### 新增

- **23 个 `kaggle_*` 工具**：环境体检与初始化、比赛列表与事实、数据准备与基线、
  LLM 迭代、写提交与形状校验、提交与回执、一条命令跑完整链路，以及融合/归档/
  回退/清理六项进阶能力。
- **设置面板**「Kaggle 自动参赛」：状态盘（9 项逐条结论 + 修复建议）、六个一键动作、
  16 个可配置项、实时日志抽屉。所有图标为手绘 SVG，无 emoji。
- **一键初始化**：自动探测 Python 3.10+，建立独立 venv，安装引擎依赖，
  以「标记文件」记录引擎版本与依赖指纹，命中即秒回。
- **一键安装 ego**：把可选组件 `dsh-ego-browser` 装进当前 profile 并热装配，
  失败按写入顺序逆序回滚。
- **引擎随包分发**：`engine/` 携带 Python 源码与 66 项回归测试，首次初始化即完整可用。

### 设计决定（都来自实测，写进代码注释）

- **提交双层门**：`requireConfirm` 与 `confirm: true` 缺一不可；`autoSubmit`
  只表示允许 agent 决定调用，不跳过确认。
- **上传走代理、Kaggle 域禁代理**：提交上传落在 Google 存储
  （`www.googleapis.com`），与 `api.kaggle.com` 的网络要求相反，
  一条 NO_PROXY 覆盖不了两者；代理地址现场探测，不写死端口。
- **预测与特征集绑定**：`write-sub` 比对特征指纹，预测陈旧即拒绝复用并全量重训，
  避免"重跑基线却提交旧预测"的静默错误。
- **参赛状态只提示不拦截**：只用能真正回答"是否加入"的字段；
  实测提交动作本身会加入比赛，因此不做前置拦截。
- **引擎可写根目录可注入**（`KAUTO_ROOT`）：装进 npm 包后 `__file__` 位于
  `node_modules`，若仍按推导写盘，升级即丢数据、只读安装直接失败。
- **子进程 cwd 不落在工作目录**：`python -m` 会把 cwd 放在 `sys.path[0]`，
  工作目录若在另一个 checkout 里，会静默加载那一份引擎。

### 引擎侧改动（相对本地 CLI 版本，共 4 处）

1. `KAUTO_ROOT` / `KAUTO_SKILL_ROOT` 覆盖可写根与桥接目录。
2. `skillbridge.try_or_none()`：桥接缺失时六条调用路径降级而非抛异常。
3. `list --format json`：宿主需要结构化结果；默认仍是 TSV。
4. `run_all_tests.py` 自适应 `tests/` 与 `tools/` 两种布局；
   面向用户工作区的断言在插件包里以 SKIP（退出码 77）退出，不记成失败。

### 测试

- TypeScript：43 项（配置容错、提交门、输出解析、作业板、路由守卫、安装规格）。
- Python：66 项全绿（其中 4 项因插件包不带用户工作区产物而正确 SKIP）。



