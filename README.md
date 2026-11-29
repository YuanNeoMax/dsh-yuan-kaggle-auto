# dsh-yuan-kaggle-auto

把一场 Kaggle 竞赛从下载数据到读回真实榜分，交给 AI 全自动走完。

装上、点一次「初始化环境」，之后对 AI 说「帮我打某场比赛」就够了。

---

## 目录

- [它是什么](#它是什么)
- [三十秒看懂](#三十秒看懂)
- [安装与初始化](#安装与初始化)
- [上手三步](#上手三步)
- [工具清单](#工具清单)
- [配置项](#配置项)
- [提交为什么要两道门](#提交为什么要两道门)
- [引擎里值得单独说的机制](#引擎里值得单独说的机制)
- [安全模型](#安全模型)
- [可选组件](#可选组件)
- [故障排查](#故障排查)
- [数据与隐私](#数据与隐私)
- [开发](#开发)
- [文档导航](#文档导航)
- [致谢与许可](#致谢与许可)

## 它是什么

一个 **DSH 插件 + 内置 Python 引擎**的组合：

- **插件层**（TypeScript）：配置面板、27 个 `kaggle_*` 工具、HTTP 路由与鉴权、状态探测、可选组件安装。
- **引擎层**（Python，随包分发）：真正干活的确定性流水线 —— 下载与切分、特征编码、交叉验证、
  LLM 候选生成与择优、融合、校验、提交闭环。

两层分开是有意的：建模与 Kaggle 语义留在 Python（那里有完整的行为测试），插件只负责装配与暴露。
引擎的 95 项回归测试在插件包装之后依然有效。

## 三十秒看懂

| 环节 | 常见失败 | 本插件的做法 |
|---|---|---|
| 切分 | 泄漏让 CV 虚高、榜分崩盘 | 结构性禁写（特征构建拿不到标签）+ 12 条静态泄漏审查 |
| 特征编码 | 高基数列被压成常数或噪声列 | 编码后退化判据 + 待预测侧覆盖率检查 |
| 提交 | 上传挂死、配额白烧 | 三步直连 API、形状校验、双层确认门 |
| 状态判据 | 把「没点过 Accept」当成「没加入比赛」 | 只用真正能回答问题的那一个字段 |
| 复现 | 分数与代码对不上 | 特征指纹 + 溯源记录 + 只增归档 |

## 安装与初始化

DSH 桌面端：**插件 → 添加插件**，输入 `dsh-yuan-kaggle-auto`，安装后启用。

命令行：

```bash
dsh plugin --profile <profile> add dsh-yuan-kaggle-auto@latest
```

装好后打开 **设置 → Kaggle 自动参赛**，点「初始化环境」。它会：

1. 找到（或提示你安装）Python 3.10+；
2. 在 `<DSH_HOME>/kaggle-auto/venv` 建一个独立虚拟环境；
3. 安装 pandas / numpy / scikit-learn / lightgbm / kaggle；
4. 跑一次导入冒烟。

只需一次；已初始化时再次点击会命中标记秒回。

## 上手三步

```text
1. 设置页 → 初始化环境        一次，约数分钟
2. 设置页 → 跑通演练          真跑一遍管线，不碰配额，约 5 秒
   设置页 → 体检              确认凭据 / CLI / LLM / 可选组件状态
3. 对 AI 说：帮我打 titanic，跑两轮迭代，先别提交
```

AI 会调 `kaggle_run`，按 `prepare → baseline → iterate → write-sub →（提交）→ receipt` 顺序执行。
面板的「观测」页可以旁路查看引擎每次调模型的 prompt / response / 耗时，只读，不影响迭代。

## 工具清单

所有工具走同一条执行链路：同 slug 串行，不同 slug 并发。

| 工具 | 作用 |
|---|---|
| `kaggle_help` | 流水线索引：六阶段、最短路径、故障排查入口 |
| `kaggle_setup` | 初始化引擎环境（幂等，可强制重装） |
| `kaggle_doctor` | 环境体检：Python / venv / 依赖 / 凭据 / CLI / LLM / 沙箱，逐项给修法 |
| `kaggle_smoke` | 离线演练：真跑 prepare→baseline→write-sub→validate，不联网、不烧配额 |
| `kaggle_connect` | 只读检查 Kaggle 凭据与 LLM 通道，不改任何凭据 |
| `kaggle_list` | 列可参赛比赛 |
| `kaggle_info` | 官方指标、每日提交限额、是否 notebook-only |
| `kaggle_rules` | 读官方评测页，把硬约束抽成可执行判据（行数 / 列名 / 值域） |
| `kaggle_status` | 本场排名与剩余提交次数 |
| `kaggle_leaderboard` | 榜首、我的名次、奖牌线 —— 判断还值不值得继续迭代 |
| `kaggle_prepare` | 下载数据 + 切分验证集 + schema 推断 |
| `kaggle_baseline` | LightGBM 基线 + K 折 CV |
| `kaggle_iterate` | LLM 树搜索迭代特征工程 |
| `kaggle_blend` | 多候选融合：相关性过滤 + 贪心权重 + 验收门 |
| `kaggle_write_sub` | 生成 submission.csv（预测与当前特征集脱节时自动重训） |
| `kaggle_validate` | 形状校验：结构层 + 官方规则层，不评分但能挡住白烧配额 |
| `kaggle_submit` | 提交（默认必须带 confirm: true） |
| `kaggle_receipt` | 读回执与真实榜分 |
| `kaggle_run` | 一条命令跑完整链路 |
| `kaggle_insights` | 离线只读进展洞察：阶段、指纹 / sha 一致性、下一步该调哪个工具 |
| `kaggle_archive` | 节点归档（只增不删） |
| `kaggle_restore` | 回退到某个归档节点 |
| `kaggle_oof` | 给留存节点补 OOF 预测 |
| `kaggle_prune` | 清理中间产物（默认只列清单） |
| `kaggle_solutions` | 检索公开解法 writeup |
| `kaggle_ego_status` | 可选组件 dsh-ego-browser 的安装状态 |
| `kaggle_ego_install` | 一键安装可选组件 dsh-ego-browser |

## 配置项

| 项 | 默认 | 说明 |
|---|---|---|
| Python 解释器 | 留空 | 自动探测；也可填绝对路径 |
| 引擎环境目录 | 留空 | `<DSH_HOME>/kaggle-auto/venv` |
| 工作目录 | 留空 | `<DSH_HOME>/kaggle-auto/work`；可指向你已有的工作区 |
| Kaggle CLI | 留空 | 用引擎环境里安装的那个 |
| LLM 通道 | `auto` | 复用 DSH 已配置的通道，通常不需要填 key；手动指定时以该通道为准 |
| LLM Base URL / 模型 / Key | 留空 | 留空沿用通道默认；手动填了模型就以你填的为准 |
| 上传代理 | 留空 | 只用于提交时访问 Google 存储；留空自动探测本机端口 |
| 线程数 | 1 | LightGBM 在部分机器上多线程会挂住 |
| 迭代轮数上限 | 4 | `kaggle_run` 的默认轮数 |
| 允许 agent 自行提交 | 关 | 只表示 agent 可以决定调用，**不跳过确认** |
| 提交前需要确认 | 开 | 开启时提交必须带 `confirm: true` |
| 启用 ego 协助 | 开 | 需要点按钮的场景交给浏览器工具 |
| 候选代码沙箱 | 开 | 仅 Windows 生效 |
| skill 桥接目录 | 留空 | 可选；留空即禁用，核心流程不受影响 |

## 提交为什么要两道门

提交会消耗当日配额，而且有的比赛**提交失败也扣次数**。所以留出两道门：

- `requireConfirm` 开启时，`kaggle_submit` / `kaggle_run --submit` 必须带 `confirm: true`，
  否则只返回「将提交什么」的摘要（含形状校验结果）；
- `autoSubmit` 只表示「agent 可以自己决定提交」，**不跳过 confirm**。

关闭 `requireConfirm` 之后仍需要 `confirm: true` —— 那一步是「我确实要花这次配额」。
引擎侧还有第二道门：提交前比对溯源指纹、形状、官方规则与截止时间，任一不满足就不发请求。

本地校验分两层：

1. **结构层**（永远可跑）：列名、行数、id 与 `sample_submission` 对齐（含前导零与精度）、重复 id、空值。
2. **官方层**（装了 skill 桥接时可跑）：读评测页原文，把会导致提交判废的硬约束抽成可执行判据 ——
   例如 titanic 的「exactly 418 entries plus a header row … error if you have extra columns」。

第二层必要的原因很直接：一次报错的提交也可能占用配额。能在本地读到官方口径，
就把「会不会白烧一次」从猜测变成可判定。`kaggle_rules` 可以在 `write_sub` 之前先查一遍。

## 引擎里值得单独说的机制

下面这些不是顺手加的功能，每一个都对应一次实测踩过的坑，详细来历见 [`docs/AUDIT-FIXES.md`](docs/AUDIT-FIXES.md)。

- **结构禁写**：候选代码在 `build_features` 阶段拿不到标签 —— target 在执行前就被剥掉。
  「不小心在验证集上 fit」不是靠审查发现，是写法上做不到。
- **提交溯源**：每次写出 submission 都记下特征指纹与节点 id；提交前比对 sha256 前 16 位，
  文件被改过或节点对不上就拒绝提交。
- **预测陈旧判定**：预测文件自带特征指纹，与当前 `baseline.json` 不符即判陈旧，自动重训。
  没有指纹记录的旧产物同样按陈旧处理（fail-closed）：宁可多花几秒重算，也不交一份与 CV 脱节的 csv。
- **自适应超时**：以 baseline 实测耗时为锚乘 8，fold 数再乘一次；没有实测时才叠规模因子 ——
  同一因素算两次会让超时形同虚设。
- **数据概览隔离**：列类型、缺失率、取值分布进 prompt 前，包进带随机后缀的隔离块；
  外部文本自带的边界标记会被中和。
- **切分指纹**：切分参数与行索引一起哈希，`baseline` 与 `write_sub` 用的是否同一份切分可以核对。
- **多列输出型提交**：`sample_submission` 有多列时按列展开预测，并对每一列都做自检。
- **融合验收门**：候选相关性全部 > 0.90 时直接放弃融合；融合分数不敌最优单模就删掉产物，
  不留一个「看起来融合过了」的文件。
- **行数契约**：候选返回的行数必须与输入对齐，否则判定为结构性错误，而不是「预测不准」。
- **离线进展洞察**：`kaggle_insights` 只读 `work/<slug>/` 的本地产物，给出阶段、
  submission sha / 特征指纹是否一致、以及带参数的下一步工具；不联网、不需要凭据、不写盘。
- **会话观测**：引擎把每次 LLM 调用的模型、effort、prompt、response、耗时旁路写到
  `work/<slug>/llm_session.jsonl`。写入失败一律静默吞掉 —— 观测绝不能把迭代拖挂。
- **三层隔离**：Windows 上先 Python 层写路径守卫（只允许 `gen/` 与 `work/` 之内），
  再用 Job Object 限资源，最后用 AppContainer 做原生文件隔离；沙箱不可用时**拒绝降级**。

### 引擎模块

| 模块 | 职责 |
|---|---|
| `cli.py` | 23 个子命令入口与各步骤编排 |
| `kapi.py` | Kaggle 语义：状态、提交直连、slug / 节点 id 校验、可写根解析 |
| `prep.py` | 下载、切分（随机 / 分层 / 时间 / 按组）、schema 推断 |
| `model.py` | 特征矩阵、LightGBM 基线、K 折 CV、submission 生成 |
| `iter.py` | LLM 树搜索：起草、改进、调试、择优、停滞换方向 |
| `blend.py` | 多候选融合：相关性过滤、贪心权重、验收门、失效化 |
| `submit.py` | 提交闭环：截止检查、溯源比对、官方规则、收据 |
| `subcheck.py` | submission 自检：结构层 + 官方规则层 |
| `insights.py` | 离线进展洞察（只读、不联网、不写盘） |
| `observe.py` | LLM 会话旁路落盘 |
| `llm.py` / `llmio.py` | 通道解析、流式调用、重试、代码块提取 |
| `journal.py` | 节点日志（并行安全） |
| `archive.py` | 节点归档与回退（只增不删） |
| `storage.py` | 抗静默损坏写盘（tmp + fsync + 回读比对） |
| `timebudget.py` | 候选超时估算 |
| `dataoverview.py` | 数据概览（进 prompt 前隔离） |
| `quarantine.py` | 外部文本隔离块 |
| `leakcheck.py` | 12 条静态泄漏审查 |
| `skillbridge.py` | 可选桥接：解法检索、官方评测页、validate / submit |
| `manifest.py` | 运行环境快照与代码指纹 |
| `_runner.py` | 候选执行：写路径守卫、环境变量白名单 |
| `appcontainer.py` / `winjob.py` | Windows 原生隔离与资源限制 |
| `ofm.py` / `runtime.py` | 转发探测、线程数等运行时环境 |

## 安全模型

面板路由不是「有个 cookie 名字就放行」，而是两道栅栏：

1. **传输栅栏**：Host 必须是回环地址、或与宿主实际绑定地址一致（通配绑定时只接受 IP 字面量）；
   Origin 必须同源；`Sec-Fetch-Site: cross-site` 直接拒绝 —— 这挡的是 DNS rebinding 与跨站 POST。
2. **会话栅栏**：cookie 必须能用宿主自己的 secret 验签（HMAC-SHA256 + 时序安全比较），
   且 authority 与有效期都要对得上。

读不到宿主 secret 时不会静默放行任何来源：只退化为「本机回环 + cookie 结构」校验，
非回环请求一律拒绝，并在日志里说明降级原因。

凭据服务**只读**：插件从不写回 `client-connection/browser-session` —— 写回会轮换 secret，
把用户所有浏览器会话踢下线。

## 可选组件

两者都**不是前置依赖**，缺了核心流程照常可用。

### ego 浏览器

装 `dsh-ego-browser` 之后，AI 在必须点按钮的场景（某些比赛要求站内接受规则）可以用
`ego_navigate` / `ego_click` 自己完成。面板上有「安装 ego」一键装。

不装也能用：实测 Kaggle 的提交动作本身会把账号加入比赛，绝大多数比赛不需要浏览器介入。

### skill 桥接

`shepsci/kaggle-skill` 提供更强的公开解法检索与提交台账。面板给出克隆命令，填了目录才启用。
缺失时 `kaggle_solutions` 会说明原因，`kaggle_validate` / `kaggle_submit` 走引擎内置实现。

## 故障排查

| 现象 | 处理 |
|---|---|
| 提示「未初始化」 | 点「初始化环境」，或调 `kaggle_setup` |
| 初始化报 pip 失败 | 看日志尾部的 pip 输出；系统代理会破坏 TLS，插件已默认显式带 `--proxy` |
| 提交报「上传通道未就绪」 | Kaggle 上传落在 Google 存储，需要本地代理；在设置里填「上传代理」 |
| 提交 403 要求接受规则 | 装 ego 后由 AI 打开 rules 页点加入；或手动点一次 |
| CV 高但榜分低 | 小数据集 CV 波动大（179 行验证集标准误约 3%），先看 `kaggle_status` 的历史提交再判断 |
| 迭代很慢 | 单轮 3–5 分钟属正常；`threads` 保持 1 |
| 找不到 Python | 装 3.10+ 后重试，或在设置里填绝对路径 |
| 面板动作没反应 | 失败原因渲染在页签下方的常驻提示区；仍无提示时看「日志」页 |

## 数据与隐私

- Kaggle 凭据**只读不写**：插件只检查 `~/.kaggle/` 是否存在，不读取、不显示 token 内容。
- 比赛数据与运行产物都在你指定的工作目录，不进包、不上传。
- 截图与日志只留在本地；没有遥测。
- `kaggle_submit` 是唯一会改变外部状态的动作，且默认需要显式确认。

## 开发

```bash
pnpm install
pnpm typecheck        # tsc
pnpm test             # vitest（TS 层，422 项）
pnpm test:engine      # 引擎 Python 回归（95 项）
pnpm build            # lib/index.js + lib/client.js + lib/types/*.d.ts
pnpm smoke            # 用真实引擎跑 doctor + list
```

`engine/` 是随包分发的 Python 源码；`lib/` 是构建产物（改了 `src/` 必须重新 build 才生效）。
`pnpm test:engine` 会自动找一个**装了依赖**的解释器（venv 优先），找不到就提示先初始化。

### 仓库卫生

两件事必须守住，`tests/repo-hygiene.test.ts` 会检查：

**真实比赛数据不进版本库。** `kauto prepare` 会把 Kaggle 下载的 zip 落在 `engine/` 根下，
一次 `git add -A` 就会提交。这不只是仓库变大 —— 数据集各有自己的许可，随代码再分发通常不允许；
真实比赛数据动辄几百 MB，进历史后只能靠 filter-branch 清理。
`.gitignore` 已挡住 `engine/*.zip` 与 `engine/*.csv`；`engine/fixtures/` 里的是**合成**夹具，
可以入库 —— 离线演练依赖它们。

**运行产物不入库。** `engine/work/` 与 `engine/data/` 的内容随每次运行变化，已整目录排除。

### 提交前

```bash
pnpm typecheck && pnpm test && pnpm test:engine && pnpm build
```

四项全过再提交。其中 `install-shape.test.ts` 与 `pack-contents.test.ts` 会真的 `npm pack`，
验证的是**装成包之后**还对不对 —— 那是「仓库内测试全绿、用户装上就坏」这类问题的唯一防线。

## 文档导航

| 想知道 | 看哪 |
|---|---|
| 现在什么状态、下一步做什么 | [`docs/STATUS.md`](docs/STATUS.md) |
| 结构长什么样、改哪里、别踩什么坑 | [`docs/ARCH.md`](docs/ARCH.md) |
| 每轮审计怎么修、怎么验 | [`docs/AUDIT-FIXES.md`](docs/AUDIT-FIXES.md) |
| 完整交接（读完即可接手） | [`docs/HANDOFF.md`](docs/HANDOFF.md) |
| 每个版本改了什么 | [`CHANGELOG.md`](CHANGELOG.md) |
| 第三方组件与许可 | [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) |
| 当初为什么这么设计（历史） | [`docs/archive/`](docs/archive/) |

接手建议顺序：先 `STATUS.md`（5 分钟知道在哪），再 `ARCH.md` 的 §4 / §5.1 / §6，然后才动代码。

## 致谢与许可

本插件自身 MIT。

**内置引擎**源自本项目的 `kauto` 实现，随包分发；Windows 沙箱部分使用 `kernel32` 的
Job Object 与 AppContainer API（纯 `ctypes`，无第三方原生依赖）。

**可选组件 `dsh-ego-browser`** 由 [Fisfzy](https://github.com/Fisfzy/dsh-ego-browser) 维护（MIT）。
本插件只做**代为安装**：不修改其代码、不改其配置、不对其行为负责。
安装会改动当前 profile 的 `package.json` 与装配层，失败会自动回滚。
它内部嵌入 ego-lite 的 MIT 代码（[CitroLabs/ego-lite](https://github.com/CitroLabs/ego-lite)），
Windows 下为社区移植，属实验性支持。

**可选组件 `kaggle-skill`** 由 [shepsci](https://github.com/shepsci/kaggle-skill) 维护。
本插件不携带它的代码，只在你指定目录时通过桥接调用。

Kaggle 是 Kaggle Inc. 的商标；本插件由社区维护，与 Kaggle 无隶属关系。
参赛时请遵守各比赛自身的规则与 Kaggle 的服务条款。
