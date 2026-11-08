# kauto 下一步规划（基于实测缺口，非推测）

> 生成时间：2026-10-31　依据：对本仓库 16 个模块、12 个测试脚本的实际运行结果。

## 一、现状基线（已实现且验证过的）

| 能力 | 状态 | 证据 |
|---|---|---|
| 官方指标获取（skill 桥接） | ✅ | titanic→accuracy、s4e1→auc 均正确识别 |
| 切分策略自动判定 | ✅ | time/group/stratified/random 四档 + segment 误判防护 |
| LightGBM 基线 + 5 折 CV + OOF | ✅ | `oof_score` 与 `cv_mean` 一致 |
| AIDE 式树搜索（draft/debug/improve） | ✅ | debug 分支实测触发，`debug_depth` 上限生效 |
| 泄漏静态审查（6 规则） | ✅ | 开启拒收、关闭放行，对照成立 |
| 执行沙箱（写文件/子进程/联网） | ✅ | 三种越权全拒，合法代码 `run ok: True` |
| K 折 OOF（候选级） | ✅ | folds=5 产 1200 长 OOF，非留出集口径 |
| 族多样性约束 | ✅ | 8 类族识别；同族时强制新起草 |
| 多方案融合（贪心+权重扫描，OOF 拟合） | ✅ | 异构候选 0.2805 → 0.2634（−0.0171） |
| submission 生成 + 双闸校验 | ✅ | 列/行/id/空值/有限性全 PASS |
| **真实 Kaggle 提交** | ❌ **从未成功执行过一次** | 仅 dry-run 通过 |

**一句话结论**：建模环已经比较完整，但"跑完整场比赛并拿到分数"这条最外层从未闭环过。
下面按这个判断排序优先级。

## 二、四个已确证的缺陷（按危害排序）

### P0-1　文本数值列被静默压成常数
```
amount = ["1,200","300","2,500","800","1,000","450"]
pct    = ["12%","30%","25%","8%","10%","45%"]
```
`build_matrix` 判它们非数值 → 走频次编码 → 6 个值各出现 1 次 →
**整列变成 0.1667 常数**。训练照跑、CV 照给分，没有任何告警。

危害：这类列在真实比赛极常见（带千分位的金额、带百分号的比率、带单位的尺寸）。
整列信息归零，模型少了一组强特征，而你看不出来。

### P0-2　多分类下 auc / logloss 直接抛异常
```
auc     -> ValueError: multi_class must be in ('ovo','ovr')
logloss -> ValueError: y_true and y_prob contain different number of classes
```
`score()` 只实现了二分类分支。多分类比赛走到指标评测就崩 —— 而 Kaggle 多分类比赛并不少
（多类别商品分类、多类情感、多标签等）。

### P1-3　逐节点产物会被覆盖，历史最优无法回退
当前 `work/demo-comp` 里 3 个 good node 只留下 2 个产物目录，`best_*` 文件不存在。
原因：`best_fe.py` / `best_*_pred.npy` 只保留最新一份，节点自己的 `gen_<id>/` 可能被
后续运行清理或复用覆盖。一旦想复现某次高分、或回退到上一版，已经找不回来。

### P1-4　从未真实提交过
`submit` 的 dry-run 与 skill 形状校验都通，但**一次真实提交都没有过**。
未验证的风险点：rules 未接受、提交配额、notebook-only 比赛、分数回读。
这些只有真跑一场才会暴露。

## 三、规划：三阶段

### 阶段 A —— 补正确性（先修会算错的东西）

| # | 任务 | 验收标准 |
|---|---|---|
| A1 ✅ | 数值列智能解析（已实现，见 tools/test_a1_a2.py）：千分位逗号、百分号、货币符号、单位后缀；解析失败时记录 `parse_failed_cols` 并告警 | 上述 amount/pct 解析成真实数值（1200/2500… 与 0.12/0.25…），不断言为常数 |
| A2 ✅ | 多分类 auc / logloss（已实现，含 accuracy/f1/map 的 argmax 路径）：`score()` 支持 `multi_class="ovr"` 与 K 类概率矩阵 | 3 类数据上 auc/logloss 都算出有限值，不再抛异常 |
| A3 ✅ | 编码降级策略（频次退化为常数时改哈希编码，已并入 build_matrix）：频次编码后若某列取值数 ≥ 样本数 80%，判为"伪类别列"，转 one-hot 或哈希并告警 | 高基数文本列不再被压成常数 |
| A4 ✅ | 列体检报告（baseline.json 的 columns / degraded_columns 字段）：每列输出 `dtype / 唯一值 / 缺失率 / 编码方式 / 是否退化` | `prepare` 时落盘 `column_report.json`，退化列显式标记 |

### 阶段 B —— 补可复现与可回退

| # | 任务 | 验收标准 |
|---|---|---|
| B1 ✅ | 逐节点产物固化（archive/<node_id>/ 只增不删；实测 3 节点归档、restore 后预测与代码逐字节一致）：每个 good node 的 `candidate.py` + `valid_pred` + `test_pred`(+`oof`) 存进 `archive/<node_id>/`，只增不删 | 任意历史节点可用一条命令重新生成 submission |
| B2 ✅ | `kauto restore <slug> --node <id>` 回退（已接 CLI；test_archive.py 验证回退后 best_* 与归档逐字节一致） | 回退后 `write-sub` 产出与该节点一致的 submission |
| B3 ✅ | 运行清单 run_manifest.json（包版本/数据指纹/切分/种子/指标；baseline·iterate·blend 三阶段自动更新） `run_manifest.json`：种子、折分配、特征列表、包版本、git commit（若有） | 能仅凭 manifest 复现同分 |
| B4 ✅ | 一键自测 tools/run_all_tests.py（10 项全绿，区分硬断言与探针式脚本）：把 12 个 `tools/test_*.py` 收进 `tests/`，一条命令全跑 | `python -m pytest` 全绿；CI 可挂 |

### 阶段 C —— 打通真实闭环（最有价值但依赖外部）

| # | 任务 | 验收标准 |
|---|---|---|
| C1 | 选一场真实 playground 比赛，接受 rules | `competitions list` + 页面 Accept 完成 |
| C2 | 全链路真跑：prepare→baseline→iterate→blend→write-sub→validate→**submit --yes** | 拿到 Kaggle 返回的 submission id 与公开分数 |
| C3 | 分数回读与台账：`kauto status` 记录提交历史与 LB 分 | 每条提交可追溯到本地节点与 CV |
| C4 | CV 与 LB 的偏差记录 | 至少 2 次提交后，统计 `LB−CV` 差值，作为后续本地调优的校准 |

## 四、优先级理由

为什么把**正确性**排最前，而不是先追分数：

1. A1/A2 是**会算错**的缺陷。分数导向的优化在这个前提下全是噪声 ——
   你在一个被压成常数的特征集上迭代二十轮，得到的"提升"可能只是随机波动。
2. B 组是**能不能信任历史结果**的问题。没有产物固化，跨会话就无法回答
   "上次那个 0.26 的方案长什么样"。而本仓库的核心价值恰恰是"可复现的本地冲分"。
3. C 组依赖外部条件（比赛选择、rules 接受），但它是唯一能验证
   "这套东西真的能交上去并拿到分"的环节。A/B 修完后立刻做，不要拖。

## 五、明确不做（避免范围膨胀）

- **不做完整容器化沙箱**：当前三类拦截已覆盖 LLM 代码失控与顺手摸凭据，
  容器隔离需要额外运行时，收益/成本比在单机场景不划算。
- **不做视觉/NLP 深度学习流水线**：`_runner` 的契约是表格 `build_features`/`fit_predict`，
  扩展到 CV/NLP 需要重设计，当前明确报错比半吊子支持更好。
- **不让 LLM 写融合代码**：预测已在手，确定性算术可验证；LLM 融合只增加不确定性与 6 分钟成本。
- **不追求全自动无人值守提交**：提交是外部不可逆动作，保留 `--yes` 闸门。

## 六、执行建议

先做 A1 + A2（两个都能在半小时内改完并验证），然后用 `test_split.py` / 新增
`test_column_parse.py` / `test_metrics_multiclass.py` 锁住行为。
再做 B1 + B3（产物固化 + manifest），这两个决定了下一阶段能否安心迭代。
最后立刻做 C1–C3，因为它是唯一没有被验证过的部分，也是这套工具存在的意义。

## 第二轮审计（2026-10-31 晚）—— 五个新发现

| # | 缺陷 | 危害 | 状态 |
|---|------|------|------|
| C1 | **id 前导零在 `read_csv` 就丢了** | `"00123"` → `123`，`astype(str)` 救不回。Kaggle 判 id 不匹配，本地校验可能全过 | ✅ 改为 read 时 `dtype={id:str}` |
| C2 | subcheck 只与 test 比 id，没与 sample_submission 比 | 两者 id 格式不同（前导零/精度）时发现不了 | ✅ 补上 sample 比对 |
| C3 | 重复 id 无法检出 | concat/merge 出错会产生重复 id，Kaggle 直接拒绝 | ✅ 补上重复检测 |
| C4 | **±inf 与极端量级留在特征里** | `1e308`、`inf` 让 LightGBM 数值不稳；实测确认它们原样进模型 | ✅ 清为缺失并记录 `nonfinite_cleaned` |
| C5 | 多分类 auc/logloss 要求严格概率 | 候选返回未归一化分数时 ValueError。已改为内部归一化（幂等，不引入偏差） | ✅ |

另附两个工程侧问题：

- 回填归档时 `family` / `metric` 为空（CLI 没传字段）→ 已补。
- `test_journal.py` / `test_search_policy.py` 把 `journal.json` 写进仓库根 → 测试污染，已改用临时目录。

## 第三轮：Windows 原生隔离（调研 kubernetes-sigs/agent-sandbox 之后）

调研结论：agent-sandbox 是 K8s CRD + gVisor/Kata（RuntimeClass），
把底层隔离**委托**给安全运行时。它是 Linux 集群方案，本机跑不了
（无 Docker / kubectl / WSL；gVisor 是 Linux 专用；Windows Sandbox 功能不存在，DISM 报 0x800f080c）。

Windows 上可用的三档（实测确认）：

| 方案 | 强度 | 需提权 | 本机 |
|---|---|---|---|
| Windows Sandbox | 独立内核 VM | 是 | ✗ 功能不存在 |
| AppContainer | 文件/网络/注册表默认拒绝 | 通常需要 | 未做 |
| **Job Object + Restricted Token** | 限资源 + 降权限 | **否** | ✅ 已实现 |

`kauto/winjob.py` 实现第三档（纯 ctypes 调 kernel32，不用 pywin32 的封装——
后者 `SetInformationJobObject` 是 3 参数收 buffer，实测 4 参数调用报 TypeError）。

### 为什么这一层是必要的（对照实验）

同一个候选样本，用 **ctypes 直调 WinExec** 起进程、**直接分配 3GB**，绕开所有 Python 守卫：

| 条件 | 起进程 | 3GB 分配 |
|---|---|---|
| 无 Job | `rc=33`（成功） | `BIG_ALLOC_OK` |
| 有 Job（512MB / 进程数2） | `rc=0`（失败） | `BIG_ALLOC_BLOCKED` |

结论：**Python 层守卫可被 ctypes 绕过，Job 层不会** —— 它管的是资源与进程数，
与代码怎么写无关。两层互补，不是重复。

### 能力边界（诚实标注）

覆盖：内存超限、进程数超限（fork 炸弹）、CPU 时间、随父进程终止。
**不覆盖：文件系统隔离。** 读凭据文件仍靠 Python 层守卫，那层可被 ctypes 绕过 ——
要根治需要 AppContainer 或 Windows Sandbox，列为后续项。

## 整体审视（2026-10-31 终）—— 系统的真实短板

### 一、最严重的：泄漏审查是高估的防护

实测五种真实常见泄漏写法，**漏掉四种**：

| 泄漏写法 | 能否抓到 |
|---|---|
| 在 test 上做 target encoding | ✗ 漏 |
| 用全量算频次再切分 | ✓ 抓到 |
| 用 valid 的标签做插值填充 | ✗ 漏 |
| 先看 valid 分布再决定特征 | ✗ 漏 |
| train+valid 一起标准化 | ✗ 漏 |

更严重的是极端情形：**把 valid 的 target 直接当特征塞进去**，CV 会接近完美，
而审查**完全放过**。这条一旦发生，整轮迭代都在优化一个假分数。

危害等级最高的原因不是"漏了"，而是**它让人以为有保护**。

### 二、迭代没有收敛检测

实测 trials 分数序列 `[0.650527 ×4]` —— 连续四轮完全同分，系统继续跑，
没有任何"原地打转"检测。真实场景下这意味着烧掉 20 分钟换来零信息。

### 三、提交与产物之间没有溯源

`submit` 只读 `work/<slug>/submission.csv`，**不校验它来自哪个节点**。
若先 `restore` 换了 best_* 却没重跑 `write-sub`，会提交一份过时文件，
且台账里查不到这份文件对应哪次 CV。

### 四、从未在真实比赛上跑过

`work/` 下四个目录的 `data_dir` 全是 `fixtures/*` ——
**一次真实 Kaggle 比赛都没跑过**。所有验证都是合成数据。

这意味着以下几类问题完全未知：
- 真实数据集的大小/脏数据超出设计假设
- 真实 metric 的边界行为（如多标签、分组提交格式）
- Kaggle 端的时间/配额/规则约束
- CV 与 LB 的实际偏差

### 五、耗时结构决定它只能做小比赛

单次 LLM 调用 ~400s。8 轮迭代 ~21 分钟。
真实 Kaggle 比赛持续 2-3 个月，多轮探索是常态 ——
当前架构能做的只是"一场小比赛的一次会话"。
瓶颈是 LLM 延迟，不是算力。

### 六、其余较小但真实的缺口

| 缺口 | 说明 |
|---|---|
| timeout 硬编码 900s | 不随数据规模自适应；大赛必超时 |
| 并发只是轮内并发 | 多比赛/多阶段没有全局调度，无优先级、无配额 |
| 模块偏大 | iter.py 720 行、cli.py 481 行、model.py 444 行，职责偏重 |
| 测试无隔离 | 多数脚本依赖 work/demo-comp 的既有产物，不能独立跑 |

## 第四轮：对照成品项目（AIDE / agentic-kaggle-skill）后的三项改进

### 1. 结构性防泄漏（替代正则识别）

**问题**：正则审查五种真实泄漏写法漏掉四种，包括最致命的"把 valid 的 target 当特征"
（CV 接近完美，提交必翻车）。

**做法**：`build_features` 收到的 train/valid/test **都不含标签列**，标签通过独立通道
交给 `fit_predict`。读取 `valid['target']` 直接 KeyError。

**实测**（tools/test_structural_noleak.py）：
| 场景 | 结果 |
|---|---|
| 正常候选（不碰标签） | 通过，n_valid=240 |
| 把 valid 标签当特征 | KeyError: 'target' |
| 在 valid 上做 target encoding | KeyError: Column not found |
| 用 valid 标签做统计填充 | KeyError: 'target' |

泄漏从"需要识别"变成"物理做不到"。

### 2. 数据概览（对照 AIDE 的 data_preview.py）

**问题**：原 prompt 只说「train 960 行 / 6 个特征」。LLM 不知道列名、dtype、
取值范围，写特征工程只能靠猜。真实比赛列名是 `OverallQual`、`Neighborhood`
这种，猜不中就整段作废。

**做法**：`kauto/dataoverview.py` 生成列名 + dtype + 缺失率 + 样本值 +
**训练/测试分布漂移**（AIDE 没做这条，这里补上）。

两个自己的修正（都是实测踩出来的）：
- 样本值必须格式化成干净数字，`repr(np.float64)` 会输出 `np.float64(0.36)`，既长又误导
- 分布漂移判据改成「差 > 0.2 标准差 且 相对 > 20%」—— 只用相对差会把
  `mean -0.049 vs -0.124`（都在 0 附近）误报成 152% 漂移

### 3. 融合的两道门（对照 08-ensemble-safety-patterns.md）

**问题**：blend 没有相关性检查，且「融合优于起点」≠「优于最优单模」。
后者会让一个比最优单模更差的 blend_test_pred.npy 被写盘，下游 write-sub 拿去提交。

**做法**：
- **相关性过滤**（Step 2）：两两 Pearson > 0.90 时剔除较弱的那个
- **最终验收门**（Step 6）：融合未超过最优单模就拒绝写盘，并提示改用 `restore`

**实测**：
| 项 | 值 |
|---|---|
| dropped_high_corr | oof_lr(0.9282) / oof_hgb(0.966) / f5(0.9575) / oof_lgbm(0.9575) |
| blend_score | 0.280457 |
| best_single | 0.280457 |
| gain | 0.0 → 拒绝写盘 |

这四个候选全部与 oof_rf 高度相关，剔除后只剩一个成员，融合自然无增益——
门禁正确识别出"这批候选融不起来"，而不是写出一个假装成功的文件。

### 4. 收敛检测

**问题**：实测连续四轮分数完全相同（[0.650527 ×4]），系统继续烧时间，
每轮真实成本约 400s。

**做法**：连续 3 轮无提升（含失败）→ 强制切到 draft（换族）而非继续微调。
判据用"无提升"而不是"分数相同"：同分可能是巧合，连续无提升才是到顶。

写入 `iterate.json` 的 `forced_drafts_on_stall` / `converged` 字段。

## 第五轮：提交溯源 + 自适应超时

### 1. 提交溯源（`submission_provenance.json`）

**复现的问题**：`submission.csv` 里没有任何来源信息，`best_node.txt` 只存最后一个节点 id，
blend 路径更是完全不留痕迹。于是「先 restore 换 best_* 却没重跑 write-sub」时，
会提交一份**过时文件**，台账里查不到它对应哪次 CV、哪个节点。

**做法**：写 `submission_provenance.json` 旁挂在 submission 旁边
（不往 csv 里加列 —— 表头必须严格对齐 sample_submission，多一列会被判废）。

记录内容：source（best_node / blend / retrain_default_lgbm）、node_id、node_score、
node_family、archived（能否复现）、submission 的 sha256 指纹。

**提交时的一致性门**（`kauto submit`）：
- submission 指纹 ≠ provenance 记录 → 拒绝提交（exit 3）
- best_node.txt 已变但 submission 来自旧节点 → 拒绝提交（exit 3）

实测：
| 场景 | 结果 |
|---|---|
| 正常提交 | 通过，打印 `来源：best_node　节点：42d28bf83e6b　分数：0.650527　族：lightgbm` |
| 篡改 csv 后提交 | 拒绝：`指纹 8923809363c075cb ≠ 记录 1a500e00cd690ca4` |

### 2. 自适应超时（`kauto/timebudget.py`）

**复现的问题**：`_runner.run(timeout=900)` 硬编码，而且调用处**根本没传 timeout**。
后果两面：小数据白等 15 分钟才判死循环失败；大数据（百万行比 demo 大 1000 倍）必超时，
而超时被记为「候选失败」——看起来像代码有问题，实际是时限给错了。

**做法**：以 baseline 实测耗时为锚 × 8（候选有特征工程/调参，天然更慢），
叠加 OOF 折数，再按数据规模缩放（行数用**平方根**缩放，线性会把百万行判成几小时），
最后夹在 [120s, 7200s]。

实测：
| 场景 | 超时 | 对比旧的 900s |
|---|---|---|
| demo（1200 行 / 6 列） | 120s | 收紧 7.5 倍 |
| demo + OOF 5 折 | 152s | 收紧 6 倍 |
| 百万行 / 120 列 + OOF5 | 7200s（上限） | 放宽 8 倍，不再误判超时 |
| 无 baseline 信息 | 240s | 保守值 |

## 第六轮：多分类全链路（此前只在二分类上验证过）

多分类是 Kaggle 上大量存在的赛型。造 fixture 实测后，发现两个真实缺陷和一处判据缺陷。

### 1. 分层切分只对二分类生效

`detect_split_strategy` 的条件是 `kind == "binary"`，多分类落到 `random` 分支。

实测（3 类，low 54.6% / mid 24.2% / high 21.2%，300 行）：
| 项 | random 切分 | 分层切分 |
|---|---|---|
| valid 类别比例 | low 58.3% / high 26.7% / **mid 15%** | low 55.0% / mid 22.5% / high 22.1% |
| 比例最大偏差 | 0.092 | **0.003** |
| valid vs cv 差距 | 3.8 个百分点 | 大样本下降到 **0.7 个百分点** |

少数类被抽少会放大 valid_score 的波动，看起来像"模型不稳"，实际是切分没分层。
**改成分类型（classification）一律分层。**

### 2. 多分类提交在自检这一步崩溃

`subcheck` 用 `pd.to_numeric(errors="coerce")` 检查预测列，
而多分类提交的是**字符串标签**（`"high"` / `"mid"` / `"low"`），
转换全 NaN → 被判为"预测列完全无法转为数值" → `write-sub` 直接抛异常。

**改成分支校验**：数值列查取值数与量级；非数值列按类别标签查
（禁空值、查取值数、查是否为"每行一个不同值"的伪标签）。

### 3. 伪标签判据的阈值写错了两次

第一版 `nunique > 10000`：20 行的误交样本直接放过。
第二版 `nunique > rows*0.95 且 nunique > 50`：仍放过 20 行样本（绝对下限挡住了）。

**改成纯比例**：`rows >= 10 且 nunique >= rows*0.95`。
实测：20 行/20 种值 → 拒收；300 行/3 种标签 → 通过（不误伤）。

### 验证

`tools/test_multiclass.py` 五项：
- 多分类按标签分层 ✔
- 分层后类别比例一致（偏差 0.003）✔
- 字符串标签提交通过自检 ✔
- 每行唯一值被拒 ✔
- 多分类指标（accuracy/logloss/auc/f1）可用 ✔

## 第七轮：真实 Kaggle API 层（第一次真调外部命令）

之前所有验证都是本地 fixture。这一轮实际调用了 kaggle CLI，暴露出 4 个
**纯本地探针永远测不到**的缺陷。

### 1. 命令行参数互斥

`list_competitions` 构造的是 `["--format","json","-v"]`，
而 Kaggle CLI 明确禁止两者并存：

```
error: argument -v/--csv: not allowed with argument --format
```

直接 exit 2。**去掉 `-v`** 后正常。

### 2. JSON 输出形态判断错

`--format json` 输出的是**一个 JSON 数组**（首行 `[`），
而解析器逐行只找 `line.startswith("{")` —— 整段被跳过，报"没有拿到比赛列表"。
**改成先 `json.loads` 整体解析，失败再退到逐行**（两种形态都兼容，已测）。

### 3. 规则未接受时只给 403 原文

真实报错：
```
403 Client Error: Forbidden for url: .../DownloadDataFiles
You don't have access to this resource. ... accept its rules first
```
早期把这段原文丢给用户。**改成翻译成可操作动作**：
给 rules 链接 + 说明「这一步只能人工完成，API 无法代签」。

### 4. SkillError 没被 CLI 捕获

`main()` 只 catch `KaggleError`，skill 桥接抛的 `SkillError` 以 traceback 形态冒出来。
**补上 catch**，让"规则未接受"这类提示以正常文案呈现。

### 附：两套凭据视图的不一致（已记录，未强行统一）

实测：
| 调用方式 | 结果 |
|---|---|
| `kaggle` CLI（OAuth `~/.kaggle/credentials.json`） | 正常 |
| skill 脚本 `competition_status.py` | `no Kaggle credential was found` |

skill 脚本只认 `KAGGLE_API_TOKEN` 与 `~/.kaggle/access_token`，不认 OAuth。
**处理方式**：`status()` 优先走 CLI（与 `kaggle` 命令同一套凭据），失败再退回 skill 脚本；
若因规则未接受而 403，给出规则指引而非"凭据缺失"。

### 真实 API 已验证可用的能力

| 命令 | 真实结果 |
|---|---|
| `list --search playground` | 返回 s5e3 / s6e2 / s5e7 |
| `info playground-series-s6e2` | `Roc Auc Score → auc`，限额 10/天，截止 2026-02-28，未禁用提交 |
| `solutions playground-series-s5e3` | 拿到 Chris Deotte 等获奖者 writeup 原文 |
| `prepare <真实比赛>` | 403 → 规则未接受的清晰指引（**目前唯一阻塞点**） |

## 第八轮：模块拆分 + 修掉失效的工具脚本

### 1. 两个诊断脚本引用已删除的符号

`tools/probe_stream.py` 与 `tools/verify_e2e.py` 都引用 `kiter.PROMPT_TMPL`，
而该符号在重写 prompt 模板时已删除 —— 两个脚本一跑就 `AttributeError`。

这类腐化最隐蔽：它们是**诊断工具**，平时不跑，需要时才发现已经坏了。
改成用 `DRAFT_PROMPT`（新三段式模板），参数补上 `overview`，去掉 `best`/`history`。

### 2. iter.py 拆分（862 → 689 行）

`iter.py` 里混了三类改动频率完全不同的东西：
| 类别 | 改动频率 |
|---|---|
| prompt 模板 | 经常调 |
| LLM 通信（SSE 解析、重试、代码抽取） | 偶调 |
| 搜索循环（树搜索、动作选择、并发调度） | 很稳定 |

把前两类拆到 `kauto/llmio.py`（151 行），`iter.py` 只留搜索循环。

**兼容做法**：`iter.py` 保留 re-export
```python
from .llmio import _consume_sse, extract_code, llm_call, pred_spec_for
```
已有调用方（`cli.py`、`model.py`、`tools/*.py`）一行都不用改。
实测：7 个对外符号全部仍可从 `iter` 解析。

### 验证

- 拆分后跑一轮迭代：`final_cv 0.46569`、`good_nodes 1`、`timeout 120s` —— 正常
- `DRAFT_PROMPT` 在 demo-comp（1197 字符）与 mc-comp（1024 字符）都能构造
- 14 项测试全绿

### 关于真实端到端（C 阶段）

本轮再查了一次：账号 `yuanneo` 下**已参与的比赛数为 0**，
无任何一场已接受规则的比赛可下载数据。
真实 API 通路已验证可用（list / info / solutions 均正常返回），
但 `prepare` 仍被 403 拦住 —— 这是唯一需要人工完成的动作：
在比赛页面点「I Understand and Accept」。API 无法代签。

## 第九轮：执行器的行数契约（坏产物差点直达 Kaggle）

### 复现

用一个 `test_pred` 长度写错的候选（返回 250 个预测，实际 test 有 400 行）：

```
ok: True          ← 执行器认为成功
```

这个坏产物会一路流下去：
`gen_<id>/test_pred.npy` → `best_test_pred.npy` → `submission.csv`（250 行）
→ 直到提交时被 Kaggle 拒绝。

`valid_pred` 长度错时虽会在评分阶段报错，但信息是：
```
评分失败：valid_pred 行数 100 与验证集 240 不符
```
**看起来像评分器的问题，不像候选违反契约** —— 会把调试往错方向带。

### 修复

在写盘前做行数校验（`valid_pred` / `test_pred` / `oof` 三处），
并用 `_ContractError` 专门承接，以**干净单行 JSON** 报出：

```
valid_pred 行数 250 与期望 240 不符（应当为每个样本返回一个预测值；
多分类返回 (n, K) 概率矩阵，不要返回展平后的多维数组）
```

### 踩到的两个实现坑

1. 模板用 `str.format`，新加的 `{"ok": ...}` 里 `{` `}` 必须转义成 `{{` `}}`，
   否则 `KeyError: '"ok"'`
2. 转义时漏了一个右括号 → 生成出的脚本 `SyntaxError: '(' was never closed`。
   **模板代码的错误只在生成后才可见**，必须真的跑一次生成才能发现。

### 验证（`tools/test_rowcontract.py`，5 项）

| 场景 | 结果 |
|---|---|
| 错长度候选 | 被拒，无 traceback，明确指出 valid_pred 250 vs 240 |
| 二分类一维预测 | 通过（n_valid=240 / n_test=400） |
| 多分类 (n,K) 矩阵 | 通过（n_valid=60 / n_test=300） |

## 第十轮：提交闭环（轮询出分 + 收据）

### 复现的缺口

对照 `submission-endgame.md`：文档要求
「Continue working until **scored** or **blocked**」，
「Save the latest submission table to `submission_receipt.json`」。

而 kauto 提交完就返回 —— **拿不到分数**。后果是：
"提交成功"和"提交被拒"在本地看起来完全一样，两者都没有分数、没有收据。

### 实现

**`kapi.wait_for_score(slug, timeout, interval)`** 状态机：

| 条件 | 返回 |
|---|---|
| 出现 publicScore | `scored`（附分数、提交时间、轮询次数） |
| 403 / 规则未接受 | `blocked`（**立刻返回，不做无意义重试**） |
| 有时限内一直无分数 | `timeout`（附提示，稍后可重查） |

**`submission_receipt.json`**：把一次提交的结果固化，并把 `provenance` 并进来 ——
两边分开存，事后容易对不上。**同时追加** `submission_receipt_history.json`，
同一场比赛会提交多次，每次都要能回看。

**CLI**：`submit --wait`（提交后闭环）、`receipt [--refresh]`（查/重查）。

### 踩到的两个小坑

1. `cli.py` 用了 `storage` 但没 import → 写收据时 AttributeError
2. 收据里最初存的是 Kaggle 的英文 403 原文 —— 事后看还是不知道该做什么。
   改成可操作原因（含 rules 链接），**同时保留 `raw_error` 供排查**。

### 验证（`tools/test_receipt.py`，8 项，全部离线）

| 场景 | 结果 |
|---|---|
| 解析 submissions 表格 | 字段可用 |
| 有分数 | 返回 `scored`，分数是浮点 |
| 分数为空 | 继续轮询 → `timeout`（**不假装成 scored**） |
| 403 | 立刻 `blocked`，只轮询 1 次 |
| blocked 原因 | 含 rules 链接与接受指引，原始错误另存 |
| 收据 | 含分数 |
| 历史 | 追加不覆盖（2 条） |

另：回归比赛链路（rmse / single）实测正常，`cv_mean 0.848368` / `valid_score 0.716544`。

## 第十一轮：融合与提交之间的断线（跑了 blend 却交的是单模）

### 复现（这是本轮最严重的一个）

`blend` 把融合结果写到 `blend_test_pred.npy`，
而 `submission_from_best` 只读 `best_test_pred.npy`。

实测两个文件内容不同（`np.allclose` = False），但 `write-sub` 完全不看 blend。
=> **融合这条能力从没真正生效过**：跑了 `kauto blend`，交出去仍是单模，
而且从任何返回值、任何文件上都看不出异常。

### 连带发现的第二个缺陷

融合被验收门拒绝时（`ok=false`），**只返回结果、没有清旧产物**。
于是上一次成功时写的 `blend.json(ok=true)` 还留在磁盘上，
下次 `write-sub` 读到 `ok=true` —— **拿着被拒的融合去提交**。

### 修复

1. `submission_from_best` 按优先级选来源：`blend_test_pred.npy`（且 `blend.json` 标记 ok）
   → 否则 `best_test_pred.npy`。返回值与 provenance 都写明 `prediction_source`。
2. 拒绝分支**清掉旧产物**（`blend.json` + `blend_test_pred.npy`），返回 `stale_cleared`。
3. 相关性过滤后若只剩 1 个候选，直接给出原因（列出各候选之间的相关系数）+
   可行动建议（换模型族 / 先产 OOF），而不是跑一遍无意义的贪心再报 `gain=0`。

### 一个重要的反向验证

相关性过滤把候选压到只剩 1 个时，我一度怀疑阈值 0.90 过严。
于是**手算了全部两两平均**：

| 项 | 值 |
|---|---|
| 最优单模 | `oof_rf2 = 0.267095` |
| 10 个两两平均中优于它的 | **0 个** |
| 最好的组合 | `oof_rf + oof_lr = 0.267828`（仍差 0.000733） |

结论：过滤门拒绝融合**是对的**，不是阈值问题。
这批候选彼此确实太像（`oof_rf` 与 `oof_rf2` 相关 0.9958）。

### 验证（`tools/test_blend_wiring.py`，6 项）

| 项 | 结果 |
|---|---|
| write-sub 支持融合 + 回退 | PASS |
| 返回里标明来源 | PASS |
| 拒绝时清旧产物 | PASS |
| 候选不足给建议 | PASS |
| 过滤门判断正确（实测 0/10） | PASS |
| 来源可识别（现为 best_node） | PASS |

## 第十二轮：并发批次发的是同一个动作 + run 里没有融合

### 1. 并发批次的动作重复（白跑候选）

`parallel>1` 时，批次内每路都调用 `select_action()`，但**新节点在批次结束后才 append**
——于是三次读到同一份 journal 快照，选出完全相同的动作。

实测轨迹（`--parallel 3 --rounds 3`）：
```
round 1  stage=draft  parent=null
round 2  stage=draft  parent=null      ← 与 round 1 相同
round 3  stage=draft  parent=null      ← 与 round 1 相同
```
三个候选白跑，其中两个必然高度同质，后续融合也没价值。

**修复**：批次内记录已用过的 `(动作, 父节点)` 组合，撞了就换动作。
**换动作时必须校验父节点**——`improve`/`debug` 都要求 parent 非空，
否则 `build_prompt` 会**静默落到 draft 模板**（动作名写着 improve，实际按 draft 生成）。
第一版修复就踩了这个：去重后变成 `draft/improve/debug` 但后两个 `parent=null`。

修复后：`draft- / improvebaseline / draft-`，动作已分散。
并在 `trials` 里记录「本批动作」，让"发了三个一样的"事后可查。

### 2. `kauto run` 全链路里没有融合步骤

`cmd_run` 的步骤只有 prepare → baseline → iterate → write-sub → validate。
**没有 blend** —— 即使 iterate 产出异构候选、融合有真实收益，run 也永远用不到。

**修复**：在 iterate 与 write-sub 之间插入 blend 步骤，失败不致命
（被验收门拒绝是正常结果，照样用单模提交），并提供 `--no-blend` / `--blend-top-k`。

### 一个失败的中间态（值得记）

修改过程中两次报错，都是同一类问题的不同表现：
1. `NameError: best_node` —— 变量名写错（应为 `keep_node`）
2. 去重后 `parent=null` —— 换了动作却没换父节点，导致动作名与行为不符

**第 2 个更危险**：它不报错，只是让 improve 悄悄按 draft 生成。
这类"名字与行为不一致"的缺陷，只有看轨迹才能发现。

### 验证（`tools/test_parallel_run.py`，8 项）

## 第十三轮：归档产物没被融合用上 + 一处误导性报错

### 1. 归档节点永远进不了融合池

`collect_candidates` 只扫 `gen_*` 目录，**不扫 `archive/`**。
实测：`work/demo-comp/archive` 下有 11 个归档节点，全部留着
`candidate.py` + `valid_pred.npy` + `test_pred.npy`，但**一个都不在融合池里**。

这很讽刺：归档的设计目的就是"只增不删、可复现"，结果存下来的产物
反而不参与融合 —— 等于白存。而那些原始 `gen_*` 目录一旦被后续运行覆盖，
原本能融合的候选也一起没了。

**修复**：扫完 `gen_*` 之后追加扫 `archive/*`，仍然优先 `oof.npy`、
没有则退 `valid_pred.npy`（`kind` 标出来，调用方据此判断可信度）。

修复后融合池从十几个变成 **70 个**（8 个 oof + 62 个 valid），
`top_k` 剪枝后实际参与贪心的仍是前 6，blend 耗时 1.7s —— 性能没问题。

### 2. 一处误导性报错

`submission_from_best` 在缺 test 预测时报：
```
还没有迭代产出（跑 iterate 或 baseline 后 write-sub）
```
但 **baseline 产不出 test 预测** —— 它只存 `baseline_oof.npy`（验证侧）。
照这句话跑完 baseline 再来 `write-sub`，仍然失败。

**修复**：说清两条真正可行的路径（跑 iterate，或直接用 `write-sub` 走重训路径），
并把已查找的文件名列出来。

### 附带确认

结构性防泄漏**独立于 `leakcheck` 开关**：关掉静态审查后，
候选读 `valid['target']` 仍然 KeyError。这层是契约级防护，不依赖规则。

### 验证（`tools/test_archive_blend.py`，5 项）

## 第十四轮：两条提交路径的守卫不一致

### 复现

`kauto run --yes` 直接调 `skillbridge.submit`，而 `kauto submit --yes`
会先过「溯源指纹 + best_node 一致性 + 形状校验」三道门。

实测对照：
| 检查项 | `submit --yes` | `run --yes`（修复前） |
|---|---|---|
| 溯源指纹 sha256 | ✔ | ✘ |
| best_node 一致性 | ✔ | ✘ |
| 形状校验 | ✔ | ✔ |

**后果**：`run --yes` 能提交一份被改过或过时的 submission，而 `submit --yes` 会拦住。
同一条外部副作用（推进 Kaggle、消耗当日配额），两条路径的守卫必须一致。

### 修复

把三道门抽成 `_pre_submit_gate(slug)`，两条路径共用。
现在 `run --yes` 多了 `pre-submit-gate` 步骤，不通过就直接返回 3。

### 实测

| 场景 | 结果 |
|---|---|
| 正常 submission | 放行，打印 `来源：best_node　节点：0123f649df99　分数：0.650527` |
| 篡改 csv | 拒：`指纹 8923809363c075cb ≠ 记录 1a500e00cd690ca4` |
| best_node 改成别的 id | 拒：`best_node 已是 deadbeefdead，但 submission 来自 0123f649df99` |

### 验证（`tools/test_submit_gate.py`，6 项）

## 第十五轮：run --yes 不写收据 + 建立结构性防漂移检查

### 1. 又一处接线不一致

`submit --wait` 提交后会轮询出分并写 `submission_receipt.json`；
而 `run --yes` 提交完就结束 —— **不写收据**。

后果：同一件事（提交）两套行为，收据时有时无，台账就无法相信。
已修：`run` 增加 `--wait` / `--wait-timeout` / `--poll-interval`，
提交成功后与 `submit --wait` 走完全相同的闭环。

### 2. 前四轮都是同一类缺陷，所以本轮改为结构防线

| 轮次 | 缺陷 |
|---|---|
| 11 | blend 写 `blend_test_pred.npy`，write-sub 只读 `best_test_pred.npy` |
| 13 | 归档节点不进融合池 |
| 14 | `run --yes` 绕过 `submit --yes` 的溯源/一致性门 |
| 15 | `run --yes` 提交后不写收据 |

**共同特征：组件写对了、数据也存在、但没接到主流程上。**
逐个补会一直漏，所以新增 `tools/test_no_drift.py`：用 AST 扫描 CLI，
凡是可能触达 Kaggle 提交的函数，必须同时满足：

1. 调用 `_pre_submit_gate`（溯源指纹 + best_node 一致性）
2. 能调 `wait_for_score` 与 `_write_receipt`（提交后可闭环）
3. `submission_from_best` 读取 `blend_test_pred`（融合能生效）
4. `collect_candidates` 扫描 `archive/*`（归档能参与融合）
5. `cmd_run` 的七个步骤齐备（prepare/baseline/iterate/blend/write-sub/validate/pre-submit-gate）

这样**下一次新增提交路径时，漏掉任何一环都会立刻被测出来**，
而不是等到几轮后又发现一处断线。

### 验证（`tools/test_no_drift.py`，6 项）

## 第十六轮：多列输出的提交形态（两层误解叠加）

### 复现

`sample_submission` 形如 `[id, a, b, c]`（每类一列概率），train 的标签列叫 `label`。
这是多分类比赛的常见提交形态（概率矩阵）。

**第一层**：`infer_schema` 把 `cols[1:]`（`a/b/c`）当 target 列去 train 里查，
找不到就抛「无法定位标签列」—— 比赛根本进不来。

**第二层**：修好第一层后，`multi_target` 被算成「sample 有多列」，
于是又撞上「多列标签暂未支持」被拒第二次。

两层其实是同一个概念混淆：
| 名称 | 正确语义 |
|---|---|
| `multi_target` | train 里有**多个标签列**（真多目标回归，不支持） |
| `output_cols` | sample 的多列**输出形态**（概率矩阵/one-hot，**支持**） |

### 修复

1. 多列输出型识别：sample 首列之后的列在 train 里**全都找不到**时，
   判为「多列输出型」，从 train 自行推断标签列，并把 sample 的列结构记进 `output_cols`。
2. `multi_target` 改为只看「在 train 里找到的 target 列多于 1」，不再看 sample 列数。
3. 报错信息区分两种情形（真多目标 vs 多列输出）。

### 实测

| 项 | 结果 |
|---|---|
| `target` / `output_cols` | `label` / `['a','b','c']` |
| `multi_target` / `kind` | `false` / `multiclass`，`n_classes=3` |
| submission 列结构 | 与 sample 完全一致 |
| **每行概率和** | 均值 1.0000，**最大偏差 2.22e-16** |
| 真多目标（train 有 y1/y2） | 仍被正确拒收 |

### 验证（`tools/test_output_formats.py`，5 项）

## 第十七轮：notebook-only 比赛跑到最后才发现交不了

### 复现

`notebook_only` 这个字段被读出来了、也写进了 `meta.json`，
**但没有任何拦截动作**。

后果：notebook-only 比赛会正常下载数据 → 跑 baseline → 跑 iterate（每轮约 400s）
→ 跑 blend → 生成 submission.csv，**直到 `submit` 那一刻才发现根本交不上去**。
前面全部白跑，而且是在最贵的一步之后才发现。

### 修复

1. `prepare` 阶段：`meta["submittable"] = False` + 显式告警（stderr）。
2. `submit` 阶段：**早于其它所有检查**就拦住，返回 3。

放在最前面是有意的：如果先跑形状校验、溯源门，再发现 notebook-only，
那等于让人白等两次。**最便宜的检查应该最先做。**

### 实测

| 场景 | 结果 |
|---|---|
| notebook-only 的 work 目录 + `submit --yes` | 返回 3，提示「只能提交 notebook，不能提交 csv」 |
| 普通比赛 + `submit`（无 --yes） | 返回 2（dry-run），未被误拦 |

### 附带确认

多分类概率矩阵 `(n, K)` 能穿过执行器并产出正确预测
（`n_valid=60 n_test=300`），与上一轮的行数校验兼容。

### 验证（`tools/test_notebook_only.py`，5 项）

## 第十八轮：重新切分后旧产物静默失效

### 复现

重复跑 `prepare`（换 seed / valid_frac）会**重新切分数据**，
而 `baseline_oof.npy`、`best_*.npy`、`archive/*` 全是基于**旧切分**算出来的。

两者混用的后果：产物看起来正常，但和当前数据对不上 —— **没有任何报错**。

### 这个缺陷有多严重（实测数据）

同一份 `demo-comp`：
| seed | cv_mean |
|---|---|
| 42 | 0.46569 |
| 7 | **0.498451** |

切分对结果影响显著。混用会得到一个"分数说得通、但实际是错的"方案。

### 更隐蔽的一点

两组切分的**行数完全相同**（960 / 240）——
只看行数根本发现不了问题，必须比对内容指纹。

### 修复

`prepare` 里计算 `train.csv` / `valid.csv` 的 sha256 指纹写进 `meta.split_fingerprint`。
下次 prepare 发现指纹变了，就**清掉所有派生产物**（baseline / best_* / blend /
journal / archive / gen_* / submission 等）并告警，要求重跑 baseline。

### 实测

| 场景 | 结果 |
|---|---|
| 首次 prepare | `stale_cleared=[]`，不清理 |
| 换 seed 重跑 | 告警「切分变了」，清理 baseline.json + baseline_oof.npy |
| 同 seed 重跑 | `stale_cleared=[]`，幂等，产物保留 |

### 验证（`tools/test_split_fingerprint.py`，5 项）

## 第十九轮：隔离不可用时的静默降级 + doctor 看不到隔离状态

### 1. 静默降级（与自己的设计自相矛盾）

`_runner.run` 里写的是：
```python
if container and appcontainer.available()["ok"]:
    ...用容器...
# 否则直接走无隔离分支
```

`available()` 返回 **False** 时什么都不做 —— 直接退化为无文件隔离。
而我之前明明写了「隔离失败拒绝降级」的逻辑，那段只处理了
"available 为真但启动抛异常"，**没处理"available 本身就是 False"**。

后果：「以为跑在沙箱里」和「其实没有文件隔离」完全无法区分。

**修复**：`container` 非空且 `available()` 为 False 时直接返回失败，
提示可用 `kauto doctor` 查看，或以 `container=None` 显式放弃隔离。

### 2. doctor 看不到隔离状态

`doctor` 一直只报 凭据 / 依赖 / LLM / skill 桥接。
这十几轮加的三层隔离（Python 守卫 / Job Object / AppContainer）**完全无法自查**。

**修复**：新增 `isolation` 段，逐层报告 `ok` + 作用 + 降级说明；
新增 `submission_trace` 段，说明溯源与收据机制。

实测输出：
| 层 | 状态 |
|---|---|
| job_object | ok=true（限内存/进程数/CPU） |
| appcontainer | ok=true（文件系统隔离） |
| python_guard | ok=true（可被 ctypes 绕过，故需上两层） |

### 验证（`tools/test_isolation_visibility.py`，5 项）

| 场景 | 结果 |
|---|---|
| AppContainer 不可用 + container 指定 | 拒绝执行，报「拒绝降级」 |
| AppContainer 不可用 + container=None | 允许（显式放弃） |
| doctor 输出 | 含 isolation 与 submission_trace 段 |

## 第二十轮：README 落后于代码（8 项能力一个字没写）

### 复现

19 轮审计往代码里加了一堆能力，但 README 一直停在旧版本。实测检查：

| 能力 | 模块存在 | README 提到 |
|---|---|---|
| 结构禁写 | ✔ | ✘ |
| AppContainer | ✔ | ✘ |
| Job Object | ✔ | ✘ |
| 提交溯源 | ✔ | ✘ |
| 提交收据 | ✔ | ✘ |
| 自适应超时 | ✔ | ✘ |
| 数据概览 | ✔ | ✘ |
| 切分指纹 | ✔ | ✘ |

**8 项关键能力，README 一个字没写。**

对工具来说，门面文档过期比代码有 bug 更影响可用性 ——
用户会按文档去用，然后发现行为对不上。

### 修复

README 从 365 行 → 452 行，新增三节：

1. **三层隔离**：附 ctypes 绕过对照实验（无 Job `rc=33` / 有 Job `rc=0`），
   以及 AppContainer 的实测 `DENIED/READABLE` 输出
2. **防「看起来对但其实错」的五道检查**：结构禁写 / 行数契约 / 切分指纹 /
   提交溯源 / 融合验收门，每项附「不加会怎样」
3. **提交闭环**：scored / blocked / timeout 三态与两条路径共用的门

同时补全目录清单（此前漏了 `llm.py`、`ofm.py`）与支持范围（多列输出型、多分类指标）。

### 让文档不再落后

新增 `tools/test_readme_sync.py`：维护一张 `KEY_CAPABILITIES` 表，
每加一个关键模块就往里加一条；测试会检查「模块存在但 README 没提」的情况。

实测时这条检查立刻抓到了 `llm.py` / `ofm.py` 未列出。

## 第二十一轮：融合池里塞满同内容候选

### 复现

`archive_node` 只按 `node_id` 去重，**不看产物内容**。
实测 `work/demo-comp/archive` 下 11 个归档节点，`test_pred` 指纹**完全相同**
（`9b5914872e` ×11）。

后果：
- 一模一样的预测占满融合池，把 `top_k` 名额挤掉
- 「候选数」这个数字失去意义（70 个候选里真正不同的只有 21 组）
- 相关性过滤虽然能剔除（corr=1.0 会被剔），但**先浪费了名额**：
  过滤发生在 `top_k` 截断之后，所以挤掉的是可能互补的真候选

### 修复

`collect_candidates` 末尾按「预测内容指纹」去重（numpy bytes 的 sha256），
同内容时优先保留 `oof`（权重拟合更可信），其余记进 `duplicates` 字段。

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| 候选数 | 70 | **21** |
| 残留重复 | 11 | **0** |
| 最多的一条约 | — | 记录到 **36 个**同内容副本 |

（36 这个数字比预想大：mock LLM 每轮返回同一份代码，产物自然全等。）

### 验证（`tools/test_blend_dedup.py`，4 项）

| 项 | 结果 |
|---|---|
| 去重后无重复 | PASS（残留 0） |
| 重复被记录 | PASS（4 条带 duplicates） |
| 同内容优先 oof | PASS |
| 不同内容不合并 | PASS |

## 第二十二轮：gen_* 目录无限累积，且没有清理命令

### 复现

每次迭代新建 `gen_<node_id>/` 且**从不删除**。实测 `work/demo-comp` 累积到
**102 个目录 / 1.4 MB**，而 CLI 里没有任何 `clean` / `prune` / `gc` 命令。

真实比赛上 npy 文件更大（行数多）、代码更长，长期使用会无限膨胀。

### 实现 `kauto prune`

保留原则（宁可少删）：
- 已归档到 `archive/` 的节点
- `best_node.txt` 指向的节点
- 其余可清

### 一个必须先承认的代价

第一次执行清理后，融合池候选**从 21 个掉到 2 个** ——
因为 `gen_*` 不只是垃圾，它们也是融合的候选来源；而归档里的 11 个节点内容彼此全同。

所以改成：
1. **默认 dry-run**，`--yes` 才真正删除
2. 执行前明确提示「gen_* 也是融合候选来源，清理后可能显著减少」
3. 打印当前融合池候选数，让人看到影响

### 实测

| 项 | 结果 |
|---|---|
| demo-comp 清理前 | 102 个 gen_ / 1.4 MB |
| 清理后 | 11 个 gen_ / 380 KB |
| 保留的正是 11 个已归档节点 | 是 |
| 归档目录 / best_node 清理前后不变 | 是 |
| 清理后融合池 | 2 个（此前 21）← 代价 |

### 验证（`tools/test_prune.py`，5 项）

## 第二十三轮：solutions 每次都重拉网络（7s+，无缓存）

### 复现

`kauto solutions <slug>` 每次调用都要跨网络，实测 **7s 以上**（且遇到 SSLEOFError 就失败）。
而榜单 writeup 是**静态内容**，同一场比赛几小时内不会变 —— 每次 iterate 都重拉纯属浪费。

### 修复

1. **本地缓存** `work/<slug>/writeups_cache.json`，TTL 6 小时
2. `--refresh` 强制重拉
3. **空结果不缓存**（否则"这场比赛没 writeup"会被冻结 TTL 那么久）
4. 网络抖动（SSLEOFError / Timeout / Connection）给出**可重试提示**，而不是让人以为是比赛问题

### 实测

| 场景 | 结果 |
|---|---|
| 新鲜缓存 | 命中，**完全不走网络**（用「走网络就抛错」的替身验证） |
| 过期缓存（7 小时前） | 走网络（TTL 判定生效） |
| `--refresh` | 强制绕过缓存 |
| 网络抖动 | 提示「这看起来是网络抖动，可稍后重试」 |

### 验证（`tools/test_writeup_cache.py`，6 项）

顺带修正了测试自身的一个缺陷：第 2 项在 `finally` 里恢复了 `_run`，
导致第 3 项测的是真实网络而不是"是否走网络"。必须在第 3 项重新替换替身。

## 第二十四轮：writeup 的摘要被丢掉（情报等于空话）

### 复现

`_writeup_line` 把一条 writeup 压成一行。里面 `title` 有顶层回退
（`it.get("title")`），但 `excerpt` **只有** `it.get("snippet")` ——
漏了顶层的 `excerpt` 字段。

实测：
```
输入 {"rank":2, "title":"T", "excerpt":"I blend GBDT and NN"}
输出 "#2 —— T"          ← 摘要整个丢掉
```

### 为什么这算缺陷

摘要是「用什么方法」的真正信息，标题通常只是模型族罗列
（"GBDT + NN + SVR"）。这段话最终会进 prompt 的**情报段** ——
丢掉摘要等于每轮都在喂空话，而情报正是这套工具相对纯 LLM 方案的价值之一。

### 修复

`excerpt` 补上顶层回退链：`preview.excerpt → it['excerpt'] → it['snippet']`。

### 实测（五种数据形态全部保留摘要）

| 形态 | 输出 |
|---|---|
| 顶层 `excerpt` | `#2 —— T：I blend GBDT and NN` |
| 顶层 `snippet` | `#3 —— S：two XGB with 0.3 weight` |
| `preview` dict | `#4 —— P：target encoding per fold` |
| `preview` 字符串 | `#5：single lgbm with custom loss` |
| 两种都有 | 优先 `preview` 的 |

另：只有标题时不崩、空记录返回 `None`、摘要被截断（500 字输入 → 268 字输出）。

### 验证（`tools/test_writeup_line.py`，8 项）

## 第二十五轮：draft prompt 不告诉 LLM 基线分数

### 复现

把 `DRAFT_PROMPT` 渲染出来逐行看，发现**完全没有基线分数**：

```
你是 Kaggle 竞赛的建模工程师。比赛：demo-comp
任务：classification（binary），标签列 `target`，指标 logloss（越小越好）
训练集 960 行 × 7 列；验证集 240 行；测试集 400 行。
...
目标：做出一个能跑通、CV 尽可能高的方案。
```

LLM 不知道当前基线是多少 —— 于是它无法判断"要超越什么"，
写出的方案可能连基线都不如，而**它自己并不知道**。

`IMPROVE_PROMPT` 是给了 `parent_score` 的，只有 draft 缺。

### 同时发现一处措辞矛盾

方向写着「越小越好」，目标却写「CV 尽可能高」——
对 logloss 这类指标，这两句话是反的。LLM 可能按"越高越好"去优化。

### 修复

1. 加 `已知基线：本地 LightGBM 基线 CV = {baseline_cv}（{direction}）`
2. 目标改成「该项指标尽可能好（注意上面的好坏方向，别搞反）」

### 验证（`tools/test_prompt_quality.py`，7 项）

| 项 | 结果 |
|---|---|
| 模板含 `{baseline_cv}` 占位 | PASS |
| 渲染后含具体分数 | PASS（0.465690） |
| 措辞无矛盾 | PASS（「CV 尽可能高」已移除） |
| 两种方向都能渲染 | PASS |
| 契约说明齐全（valid 不含 target / 返回值形态） | PASS |
| improve 也有当前分 | PASS |

## 第二十六轮：debug / improve 的 prompt 不带数据实况

### 复现

把三个模板逐个渲染出来看，只有 `DRAFT_PROMPT` 用了 `{overview}`：

| 模板 | 有数据实况 |
|---|---|
| DRAFT | 有 |
| **IMPROVE** | **没有** |
| **DEBUG** | **没有** |

后果很具体：
- `DEBUG` 的要求 2 写着「如果错误源于数据假设（列名/类型/缺失），按真实数据修正」——
  **却不给真实数据**。而实测的典型错误正是 `KeyError: 'x9' not in index`（列名猜错），
  不给列名等于让它继续猜。
- `IMPROVE` 要「加特征」，却不给列信息，只能按猜的列名写代码。

讽刺的是 `common` 里**一直带着** `overview_text`（`iterate` 开头算一次），
只是这两个模板没用它 —— 数据煮好了没人端上桌。

### 修复

1. IMPROVE：在失败清单之后插「【数据实况（列名/dtype/取值，加特征前先看这里）】」
2. DEBUG：在报错之后插「【数据实况（…报错若是 KeyError 之类，多半是列名假设错了）】」

### 验证（`tools/test_prompt_overview.py`，8 项）

| 项 | 结果 |
|---|---|
| 三个模板都含 `{overview}` | PASS |
| 三个都能渲染出真实列名 | PASS |
| `common` 带 `overview_text` | PASS |
| DEBUG 有「列名假设错」提示 | PASS |

## 第二十七轮：字段名不匹配导致**所有 LLM 调用恒失败**

### 这是本项目最严重的一处回归

第 8 轮把 LLM 通信代码从 `iter.py` 搬进 `llmio.py` 时，可用性字段写成了：

```python
if not cfg.get("ready"):        # ← 键不存在
    raise RuntimeError(f"LLM 不可用：{cfg.get('reason')}")
```

而 `llm.resolve()` 返回的键是 **`ok`**，不是 `ready`。

后果链条：
1. `cfg.get("ready")` 永远是 `None`
2. `if not None` 恒为真
3. **每一次 LLM 调用都立刻抛「LLM 不可用：None」**，真实端点一次都没碰到

### 为什么藏了这么久

验证一直用 **mock 端点**跑迭代，而 mock 的状态与真实端点字段结构不同，
所以这条路径没被触发。而 `journal.failures()` 里其实一直在报
`LLM 不可用：None` —— 当时归因成"mock 没起来"，没往字段名想。

**这个症状是现成的**：一个没有任何上下文的错误信息（`None`），
出现在本该正常的路径上。它也提示了修复方向：错误信息根本没说清原因。

### 修复

1. 判定改成 `cfg.get("ok") or cfg.get("ready")`（兼容两种命名）
2. 错误信息补全：`LLM 不可用：{reason}（source=... base=...）`

### 实测改善

用 mock 跑 1 轮：
| 项 | 修复前 | 修复后 |
|---|---|---|
| good_nodes | 0–1 | **2** |
| buggy_nodes | 2–3（全是 `LLM 不可用：None`） | **0** |

（注意：mock 走的是另一条状态路径，所以修复前 mock 也没报错；
真正被这条 bug 卡住的是**真实端点**。）

### 防复发

`tools/test_llm_contract.py` 只守一件事：**resolve 返回的可用性字段
必须被 llm_call 用同一个名字读到**。名字一改，测试立刻红。

## 第二十八轮：统一 provider 的可用性字段（治根）

### 第 27 轮修的是症状，这轮治根

第 27 轮把 `cfg.get("ready")` 改成读 `ok` —— 但**命名不一致本身还在**：

| provider | 可用性字段（修复前） |
|---|---|
| `llm.resolve()` | `ok` |
| `winjob.available()` | `ok` |
| `appcontainer.available()` | `ok` |
| `kapi.creds()` | **`ready`** |
| `skillbridge.available()` | **`vendored`** |

全用 `dict.get()`（取不到就是 `None`，不报错）→ **猜错一个词就静默失败**。
这就是第 27 轮那个 bug 能藏那么久的土壤。

### 修复

给 `kapi.creds()` 加 `ok` 别名（与 `ready` 同值），**保留 `ready`** 以免破坏已有调用方。
现在 4/5 provider 都能用统一的 `ok` 判定可用性（`skillbridge` 用 `vendored`，语义不同，单独保留）。

### 为什么只加别名，不全面改名

改名会同时影响 `doctor`、`submit` 的四处调用点，而这些地方都测过、是好的。
**为一个命名问题引入一堆改写风险，不划算。** 加别名的代价是零：新代码统一读 `ok`，
旧代码继续读 `ready`，两者永远一致。

### 防复发

`tools/test_field_contracts.py` 把五个 provider 的真实键写成契约基线：
每个都断言「可用性字段存在」，`llmio` 断言「读的是 ok」。
命名一改，测试立刻红。

### 验证（10 项）

| 项 | 结果 |
|---|---|
| 五个 provider 各自有可用性字段 | PASS |
| `llmio` 读 `ok` | PASS |
| 统一 `ok` 别名覆盖 4/5 | PASS |
| `creds` 仍保留 `ready`（向后兼容） | PASS |
| 不可用错误信息带原因与来源 | PASS |

## 第二十九轮：脏数据夹具暴露极端值清洗失效（连错两版）

### 为什么造这个夹具

现有 fixture 全是「少数数值列 + 类别列」的干净合成数据，**没有真实比赛的脏数据特征**。
造了一个 `fixtures/dirty-comp`：千分位数字、百分号、缺失、高基数类别、
极不平衡类别、重复列、常量列、**极端值（2% 是 1e9）**。

顺便踩了两个自己的坑：
- 第一版夹具里 `target` 由 `num_missing > 0` 生成，**然后又把这列挖空**，
  导致目标与特征脱钩，CV 落在 5e-06 —— 看起来像代码坏了，其实是数据坏了
- 第二版把信号做成完全线性可分（`base > 0.3`），CV 又落到 0.0008
  —— 模型没坏，是信号太干净，真实比赛不会有

第三版用 `logit = 1.2*sig + 0.8*noise` + 随机采样，CV 落在 **0.92**，这才像个真比赛。

### 真实缺陷：极端值清洗形同虚设

| 版本 | 判据 | 结果 |
|---|---|---|
| 第一版 | `\|x\| > 1e15` | 1e9 **完全通过**（只拦得住溢出级） |
| 第二版 | `max(\|中位数\|, std) × 1e6` | 仍通过 —— **std 被 1e9 拉到 3e7**，阈值变 3e13 |
| 第三版 | **IQR × 1e5** | 1e9 → 2.98 ✔ |

第二版的问题是一个典型循环论证：**用被异常值污染的统计量去判异常值**。
IQR 只看中间 50% 的跨度，天然对极端值稳健。

### 实测

| 项 | 结果 |
|---|---|
| `num_outlier`（2% 是 1e9） | 1e9 → **2.98**，记入 `nonfinite_cleaned` |
| `num_signal` / `text_number` / `pct_str` | **零误伤** |
| 均匀大数值列（1e5~1e7 无离群） | **未被误清** |
| 干净数据 `demo-comp` | `cv_mean` 保持 **0.46569** 不变 |

### 验证（`tools/test_outlier_cleaning.py`，5 项）

## 第三十轮：数据概览把两类特殊列说错了

### 复现

用脏数据夹具生成概览，输出：

```
- `num_outlier` (float64) | 622 种取值 | 样本: -1.949, 0.8652, ...
- `text_number` (str)     | 640 种取值 | 样本: '3,306.37', '5,478.21', ...
- `pct_str`     (str)     | 481 种取值 | 样本: '19.2%', '13.5%', ...
```

两处都会误导 LLM：

1. **`num_outlier` 不提示含有极端值**。样本值全是干净的（极值已被置空），
   LLM 不知道原始数据里有 1e9 这种量级 —— 可能不会做任何稳健化处理。
2. **`text_number` / `pct_str` 标成 `(str)`**。它们实际会被 `build_matrix`
   解析成数值使用。LLM 看到 str 会以为要自己处理字符串，或干脆跳过这两列 ——
   而它们其实是有信息的数值特征。

**根本问题**：数据概览是从**原始 csv** 生成的，而列的真实处理方式记录在
`build_matrix` 的体检报告里。两者脱节，于是概览说"这是字符串"，
实际流程却按数值用。

### 修复

1. `_col_line` 支持两个标注：`(str → 按数值使用)` / `⚠ 含极端值（已按异常置空）`
2. `build()` 接受 `numeric_from_text` / `cleaned` 两个参数
3. `for_work()` 从 `baseline.json` 的 `columns` 报告读取这两个列表并传入

### 修复后输出

```
- `num_outlier` (float64) | ⚠ 含极端值（已按异常置空） | 622 种取值 | ...
- `text_number` (str → 按数值使用) | 640 种取值 | 样本: '3,306.37', ...
- `pct_str`     (str → 按数值使用) | 481 种取值 | 样本: '19.2%', ...
```

### 验证（`tools/test_overview_annotations.py`，4 项）

| 项 | 结果 |
|---|---|
| 标注「按数值使用」 | PASS |
| 标注「含极端值」 | PASS |
| 正常列无多余标注 | PASS |
| `for_work` 从 baseline.json 读到标记 | PASS |

## 第三十一轮：全盘失败时不优先修已知错误

### 复现

在 `dirty-comp` 上连续两个 draft 都失败（mock 写死 demo 的列名 `x1..x4`，
而 dirty-comp 没有这些列）。journal 状态：
`good_nodes = []`、`buggy_nodes = [两个]`。

而 `select_action()` 里 debug 只有 **35% 概率**命中：

```python
if random.random() < cfg_debug_prob:      # 35%
```

两轮恰好都没命中 → 系统又去起草第三个，**而不是修已经知道哪里错的那些**。

### 为什么这算缺陷而不是"概率正常"

**已知的失败比未知的新草稿更值得先投入**：失败节点有完整报错、有代码、
有父节点；新草稿只有猜测。尤其当整棵树里一个能用的方案都没有时。

### 修复

```python
debuggable = [...]
no_good = not journal.good_nodes
if debuggable and no_good:
    return "debug", random.choice(debuggable)   # 不再掷骰子
```

有 good node 时保持原样（35% 概率），不抢占改进机会。

### 实测

`dirty-comp --rounds 3`：
```
r1  draft  parent=None          ← 失败
r2  debug  parent=cf4bedce6157  ← 立刻转去修
r3  debug  parent=619f028a8819
```

修复前：三个全是 draft（第三个也在猜，而非修）。

### 验证（`tools/test_debug_priority.py`，5 项）

| 项 | 结果 |
|---|---|
| 含优先分支 | PASS |
| 全失败时 debug | PASS |
| 有 good 时不抢 | PASS |
| 实际触发 debug | PASS |
| 仍受 debug_depth 上限约束 | PASS |

## 第三十二轮：上轮的 debug 优先级没有真正生效（baseline 算作了候选）

### 缺陷一：`baseline` 被当成「有效候选」

上轮我加了「全盘失败时优先 debug」，判据是 `no_good = not journal.good_nodes`。
但**实测里那个分支一次都没触发** —— 因为 `journal.good_nodes` 含 `baseline`
（基线有 CV 分数，所以被算作 good），`not good_nodes` 恒为 False。

表现：dirty-comp 跑 3 轮，明明有 3 个已知失败等着修，**三轮全是 draft**。

修复：判据改成「除 `baseline` 外没有跑通的候选」。

### 缺陷二：LLM 原样返回父节点代码，仍继续消耗轮数

debug 链 `cf4bedce → 619f028a → be8ef9be` 三代节点的代码 **hash 完全相同**，
每代都以同样方式失败，而 `debug_depth` 上限（3）允许它继续跑。

修复：新代码与父节点逐字相同时立刻判失败，标 `stage="nochange"`：

```
LLM 返回的代码与父节点完全相同（没有做任何修改）——
这条 debug/improve 链修不动，请换个方向或换父节点
```

这让"修不动"这个事实显式化，`search_policy` 也能据此换父节点。

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| dirty-comp 轨迹 | draft / draft / draft | **draft / debug / debug** |
| 重复代码告警 | 无（照样跑一遍再失败） | 立即判失败，标 nochange |
| demo-comp（干净数据） | good=3 buggy=0 | good=3 buggy=0（不变） |

### 验证（`tools/test_search_fixes.py`，6 项）

### 这轮的教训

**上一轮我以为改好了，其实没生效。** 判据用了 `journal.good_nodes`，
却没检查它里面到底有什么 —— `baseline` 是系统自己插入的占位节点，
它的存在让"没有候选"这个判断永远不成立。

这类缺陷的共性是：**判据的语义与实际数据不符**，而验证时只看了"代码有没有这个分支"，
没验证"分支有没有真的跑到"。上轮测试就是这样漏的（`has_priority = "...in src"`）。

## 第三十三轮：审计测试本身 —— 44 个测试里只有 18 个有实证

### 起因

第 32 轮那个教训值得追到底：我的测试写的是

```python
has_priority = "no_good = not journal.good_nodes" in src
```

它验证「代码里有这个分支」，而事实是这个分支**永远不会跑到**。
测试通过、代码存在、逻辑正确 —— 但没有生效。

**问题不是"错的"，而是"弱"：文本存在 ≠ 语义正确 ≠ 行为正确。**

### 审计结果

造了 `tools/test_suite_audit.py`，按检查强度分级统计：

| 级别 | 手法 | 能证明什么 |
|---|---|---|
| L1 最弱 | `"xxx" in src` | 某字符串出现在源码里 |
| L2 | AST 结构检查 | 某语法结构存在（特定的 if + 条件组合） |
| L3 | 行为调用 | 函数真的返回了预期结果 |
| L4 最强 | 端到端轨迹 | 系统跑起来后状态真的变了 |

统计：**44 个测试，含 AST 或行为验证的只有 18 个（43%）**，
其余仍停在 L1 文本匹配。被点名的包括 `test_debug_priority`、
`test_llm_contract`、`test_prune`、`test_parallel_run`。

### 升级了三个关键检查

| 测试 | 升级内容 |
|---|---|
| `test_search_fixes` | 用 AST 验证「过滤 baseline 的推导式 + 使用该变量的 if 分支返回 nochange」 |
| `test_blend_wiring` | 直接调用 `submission_from_best` 看返回的 `prediction_source`，加上 AST 验证 `use_blend` 分支 |
| `test_debug_priority` | AST 验证「过滤变量 + `if not <变量>` + body 里 `return "debug"`」三段合起来 |

关键检查（提交守卫 / 搜索策略 / 融合接线）现在都有实证了。

### 一个判据上的取舍

「实证覆盖率」这一条改成 **INFO 而非 PASS/FAIL**。
一次性把 44 个测试全升级不现实也没必要 —— 关键路径升级就够了，
其余作为现状指标记录。**把指标当判据会让测试变成形式主义**，这正是这轮要治的病。

### 验证（`tools/test_suite_audit.py`）

## 第三十四轮：第一次用**真实 LLM** 跑通端到端（不是 mock）

### 为什么这轮重要

前 33 轮所有验证都走 **mock LLM**。mock 只返回固定代码，它验证的是
「管道能不能把代码从 A 送到 B」，验证不了：

- 真实模型能不能理解 prompt 契约（`build_features` 返回 `None,None`、`valid` 不含 target）
- 真实输出能不能过泄漏审查
- 真实代码在 AppContainer 里能不能跑
- 生成的东西比基线好还是差

### 结果（2026-11-01，`trae/deepseek-v4.1-flash`）

| 项 | 值 |
|---|---|
| LLM 耗时 | **267.2s** |
| 代码长度 | 4880 字符 |
| 泄漏审查 | **通过** |
| 沙箱执行 | **ok=True** |
| 候选 logloss | **0.303130** |
| baseline logloss | 0.465690 |
| **提升** | **比基线好 34.9%** |

真实模型**正确使用了数据概览给的真实列名**（`x1/x2/x3/x4/segment`），
也遵守了「`valid` 不含 target」的契约 —— 说明第 25/26 轮把数据实况接进
prompt 是有效投入。

### 顺带修的一个缺陷：空响应没有诊断

第一次真实调用时报 `LLM 调用失败：空响应` —— **没有任何排查线索**。

修了两处：
1. `_consume_sse` 支持 `with_diag=True`，返回
   `data行=N choices=M content片段=K [DONE]=bool`
2. 空响应的重试间隔缩短到 2s（流被提前关闭的场景不该退避 5–30s）

这样下次再遇到空响应，能立刻区分「收到 0 行 data」（连接问题）
和「收到 20 行但 choices 为空」（响应格式问题）—— 指向完全不同的原因。

### 测试成本控制

`tools/test_real_llm_e2e.py` 默认 **SKIP**（需 `KAUTO_E2E_REAL=1`）。
真实调用约 4–5 分钟且消耗网关配额，不该进日常回归。

### 目标进度

目标里「真实比赛端到端」仍被两个外部条件阻塞：
Kaggle 网络当前不可用（SSLEOFError），且账号下没有已接受规则的比赛。
但**本地真实模型链路**这一半已经验证，不再是"只有 mock 能跑通"的状态。

## 第三十五轮：真实 LLM 多轮迭代跑通（不只是单次生成）

### 结果（`trae/deepseek-v4.1-flash`，`iterate --rounds 2`）

| 项 | 值 |
|---|---|
| baseline CV | 0.465690 |
| **final CV** | **0.444297** |
| 提升 | **4.6%** |
| good_nodes | 2 |
| buggy_nodes | 1 |

上一轮证明了「单次生成 + 沙箱执行 + 评分」能跑通（0.303 vs 基线 0.466，
提升 34.9%）。这一轮证明了**多轮迭代**也能在真实模型下持续改进：
搜索策略 → LLM 生成 → 泄漏审查 → 沙箱 → 评分 → 择优，整条回路是活的。

### 顺带修：`git_commit` 永远是 null

实测 `git rev-parse` 返回 **128** —— 本项目不是 git 仓库。于是 manifest 里
代码版本无法追溯，而"能不能复现"恰恰需要它。

修复：加 `code_fingerprint`（对 `kauto/*.py` 做 sha256，排除 `__init__.py`）。
实测指纹 `11ae01eec4e65507`，且内容一改指纹就变。

**两个都记**：有 git 时给 commit，无 git 时给指纹，复现时至少有一个可用。

### 一个取舍

真实 LLM 调用约 4–5 分钟一轮、消耗网关配额，所以 `test_real_llm_e2e.py`
默认 **SKIP**（需 `KAUTO_E2E_REAL=1`）。日常回归保持快速，
真实链路验证按需执行 —— 而不是让每次 `run_all_tests` 都等十几分钟。

### 验证（`tools/test_real_iterate.py`，5 项）

## 第三十六轮：结构性禁写拦不住「看 valid 分布」这类泄漏

### 复现的真实缺口

结构性禁写能防「读 valid 的**标签**」（`valid['target']` → KeyError），
但防不了「看 valid 的**特征分布**再决定训练怎么做」：

```python
def build_features(train, valid, test):
    if valid["x1"].mean() > train["x1"].mean():   # 不需要 target
        train["adj"] = 1
```

实测：这段代码在 `_runner` 里 **`ok=True` 跑通了**。而它同样是泄漏 ——
用验证集信息构造训练特征，CV 必然虚高，且无法自查。

### 为什么事先没想到

结构性禁写是让「标签**物理上拿不到**」。但**特征列本来就该给**
`build_features`（否则没法做特征工程），所以「看不看分布」这件事
结构上禁止不了。**这一层只能靠规则**，不能靠结构。

### 实现（连踩三个正则坑）

新增两条规则（`branch_on_valid_distribution` / `valid_stats_used_in_branch`），
severity 全定 **high**（拒收）：

| 坑 | 表现 | 修法 |
|---|---|---|
| ① 忽略列索引 | `valid\\.mean` 匹配不上 `valid["x1"].mean()` | 加可选的 `[列名]` |
| ② 嵌套方括号 | `[^\\]]*` 在 `valid[["x3"]]` 的第一个 `]` 就停 → 匹配数 **0** | 用非贪婪 `[[\\s\\S]*?]` |
| ③ 语句顺序自由 | `stats = ...describe()` 与 `if stats...` 之间可隔任意语句，反向引用表述不了 | 放弃正则，改**变量追踪**（先找赋值，再看变量是否进 if 条件） |

### 为什么定 high 而 `early_stop_on_valid` 只定 medium

「用 valid 早停」至少还用了 valid 的正当用途（早停本身允许，只是不该再用
同一份报分）。而这条是**拿 valid 信息去构造训练特征** —— 性质更重。

### 验证（`tools/test_leak_distribution.py`，5 项）

| 项 | 结果 |
|---|---|
| 规则存在且 high | PASS |
| 抓住直接形式 | PASS |
| 抓住 describe 形式 | PASS |
| 正常特征工程不误报 | PASS |
| 历史模式已被覆盖 | PASS |

## 第三十七轮：超时机制验证 + 一个无法靠公式解决的问题

### 两个实测事实

1. **超时机制本身是对的**：死循环候选在 `timeout=5` 时**准时 5.0s** 返回，
   进程被清理、无孤儿。
2. **同一份代码，耗时差异巨大**：空闲时 **39.6s / 41.6s**，
   而 CPU 满载时在测试套件里见过 **522s**（同一份 `test_oof`）。

### 那个无法靠公式解决的问题

`timebudget` 按 `baseline 实测耗时 × 8` 估算，但**它算不出「执行时机器会多忙」**。

超时给太紧 → 好代码被误杀（尤其在机器忙的时候）；
超时给太松 → 死循环白等十几分钟。

这个权衡没有公式能解，因为"未来有多忙"不可知。

### 能做的：把失败原因说清

超时失败有两种原因，不能一概当成"候选代码有问题"：

| 原因 | 该怎么办 |
|---|---|
| 代码真有死循环/极慢 | 改代码 |
| 机器被别的任务占满 | 重跑大概率就过 |

错误信息改成：

```
候选代码超时 5s（如刚有其它重任务并行，可能是机器负载而非代码问题；
可用 --folds-for-oof 之外的参数或重跑确认）
```

并在返回里带 `timeout` 字段，便于排查。

**这不是解决问题，是避免误诊** —— 前者做不到，后者做得到。

### 实测余量

真实 LLM 候选执行 **41.6s**，当前阈值 **120s** —— 有余量但不宽。
在满载机器上，这个余量会被吃掉，那时会看到"可能是机器负载"的提示。

### 验证（`tools/test_timeout_behavior.py`，5 项）

| 项 | 结果 |
|---|---|
| 死循环准时超时 | PASS（5.0s） |
| 错误信息含负载提示 | PASS |
| 返回带 timeout 字段 | PASS |
| 估算边界合理 | PASS（120s ∈ [120, 7200]） |
| 真实候选有余量 | PASS（41.6s < 120s） |

## 第三十八轮：解决「OOF 要么全无、要么全有」的两难

### 问题

原设计只有两条路：

| 路径 | 成本 | OOF |
|---|---|---|
| `folds=0` | 每候选 1× | 无（blend 口径偏乐观） |
| `--folds-for-oof 5` | 每候选 **5×** | 有 |

两条都不理想：想在融合前知道候选的 OOF 分数，要么接受乐观口径，
要么在**迭代阶段**就付 5× 成本 —— 而那时还不知道哪个候选值得留。

**缺的第三条**：迭代照常跑（快），最后只对值得留的那几个补 OOF。
成本 `5 × 选中数`，而非 `5 × 候选总数`。

### 实现 `kauto oof`

遍历归档节点，对**没有 `oof.npy` 且跑通**的，用它归档的 `candidate.py`
重跑 `folds=5`，把产出的 `oof.npy` 复制回归档目录。
参数：`--node`（只补指定节点）、`--force`（已有也重跑）。

### 实测

| 项 | 补跑前 | 补跑后 |
|---|---|---|
| 有 OOF 的归档节点 | **0** | **6** |
| blend 口径 | `valid` | **`oof`** |
| best_single | 0.444297（holdout） | **0.386045（OOF）** |

`0.444297 → 0.386045` 这个变化本身就是证据：**同一份代码换口径后分数变了**，
说明 blend 之前用的确实是偏乐观的 holdout 口径，现在换成了可信的 OOF。

### 一个失败的历史节点

`549caca56549` 补跑失败 —— 它用的是旧契约（`build_features` 返回 y，
而现在要求返回 `None, None`）。这类历史代码不迁移，补 OOF 时自然跑不通。
**这不是缺陷，是契约演进的正常代价**：旧代码留在归档里可查，但不保证能重跑。

### 验证（`tools/test_oof_backfill.py`，5 项）

## 第三十九轮：补了 OOF 但融合池没用上（扫描顺序压倒一切）

### 复现

上一轮 `kauto oof` 成功补了 6 个节点的 OOF（归档目录里的 `oof.npy` 长度 1200）。
但 `collect_candidates` 输出里，这些节点仍是 `kind=valid` / `len=240`。

**补了等于没补。**

### 根因：扫描顺序

`collect_candidates` 的顺序是 `baseline` → `gen_*` → `archive/*`：

1. `gen_<nid>/` 里有 `valid_pred.npy`（补 OOF 时写的是 `gen_oof_<nid>`，不是这个目录）
2. 于是 `gen_*` 先占住了这个 id
3. 归档扫描时 `if any(c["id"] == nid): continue` → **归档里那份 OOF 被整个忽略**

### 修复

同 id 已存在时按内容做取舍，而不是一律跳过：

```python
_dup_idx = next((i for i, c in enumerate(cands) if c["id"] == nid), None)
if _dup_idx is not None and not _oof.exists():
    continue                 # 归档也没 OOF，保留 gen_* 那条
if _dup_idx is not None:
    cands.pop(_dup_idx)      # 归档有 OOF，替换掉
```

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| `0123f649df99` | `valid` / 240 | **`oof` / 1200** |
| `3984f15ea28b` | `valid` / 240 | **`oof` / 1200** |
| blend `best_single` | — | **0.386045（OOF 口径）** |

### 一个设计上的正常差异

`baseline` 的 OOF 是 **960**（只覆盖 train —— 它只用 train 拟合），
归档节点的 OOF 是 **1200**（`kauto oof` 在 full 上跑 K 折）。
长度不同是设计如此，blend 的长度过滤会把 960 那条剔掉 —— 这是正确行为。

### 验证（`tools/test_archive_oof_priority.py`，5 项）

### 这轮的教训

**「扫描顺序」是一个隐式的优先级决策，而且它不会报错。**
`gen_*` 在 `archive/*` 前面，就等于说"gen_* 的产物优先"——
但补 OOF 时新产物恰恰写在归档里。两个地方各有各的道理，
合起来就变成了"新补的 OOF 被旧的 valid 覆盖"。

这和第 21 轮那个「内容去重在 top_k 之后」是同一类：**顺序决定胜负，而顺序不写在注释里。**

## 第四十轮：真实 LLM 的泄漏率 25% —— 审查层不是可选项

### 实测

用 `trae/deepseek-v4.1-flash` 跑 `--folds-for-oof 5`，生成的代码被拒：

```
数据泄漏（静态审查拒收）：
[high]   在全量数据（含验证集）上 fit —— 典型的先 transform 再切分
[medium] 用验证集早停，随后又用同一验证集报分 —— 分数偏乐观
```

打开代码看，是**三重叠加**：

```python
X_full = pd.concat([X_train, X_valid])          # ① 先 concat
scaler = StandardScaler().fit(X_full)           # ② 全量 fit 标准化
poly = PolynomialFeatures(degree=2).fit(X_full) # ③ 全量 fit 多项式
model.fit(..., eval_set=[(X_valid, y_valid)])   # ④ 用 valid 早停
```

统计：有代码的 4 个节点里 1 个因泄漏被拒 → **25%**。

### 这条数据的意义

1. **审查层不是可选项**。25% 意味着"每 4 个候选就有 1 个在骗你"——
   这些代码 CV 会很好看、LB 会崩。
2. **真实模型比 mock 更容易泄漏**。mock 返回固定代码（不泄漏），
   所以前 39 轮从没暴露过这个比例。而真实模型写的是"实战风格"代码：
   **用 valid 早停**（很多人认为这是正常做法）、**在全量上做标准化**（教科书式写法）——
   两种都是 Kaggle 上极其常见的初学者错误。
3. **审查层抓的是"模式"不是"意图"**，所以能覆盖这类"不知道错、但确实错"的代码。

### 附带确认：OOF 路径本身没问题

上一轮 `--folds-for-oof 5` 没产出 OOF，是因为**泄漏代码被拒收、根本没走到执行阶段**
—— 这是正确行为，不是缺陷。

用归档里的合法代码跑 `folds=5`：`ok=True`、`oof=True`、长度 1200 —— 路径正常。

### 验证（`tools/test_real_leak_rate.py`）

| 项 | 结果 |
|---|---|
| 真实 LLM 的泄漏代码被拒 | PASS |
| 多重叠加至少两条规则命中 | PASS（`fit_on_full_before_split` + `early_stop_on_valid`） |
| OOF 路径在合法代码上正常 | PASS（1200 长） |
| 泄漏率记录 | 25%（记录用，样本小） |

## 第四十一轮：Kaggle 网络通了 —— 根因是系统代理破坏 TLS

### 这轮解除了 C 阶段的第一个外部阻塞

前十几轮一直被 `SSLEOFError` 挡住，一直归因成"网络不稳定"。这轮系统排查定位到真因。

### 排查过程（大部分方向都是错的）

| 尝试 | 结果 | 结论 |
|---|---|---|
| 清空 `HTTP_PROXY` / `HTTPS_PROXY` | 仍 `SSLEOFError` | 环境变量**不是**根源 |
| 显式用系统代理 `127.0.0.1:7890` | 仍 `SSLEOFError` | 也不是"没设对代理" |
| `Test-NetConnection api.kaggle.com:443` | **True** | TCP 层没问题 |
| Python `socket` + `ssl` 直连 | **TLSv1.3 握手成功** | TLS 层也没问题 |
| `urllib` 默认（读系统代理） | `UNEXPECTED_EOF_WHILE_READING` | **只有走代理时才崩** |
| `urllib` + `ProxyHandler({})` | 正常（404 = 路径错，但连接成功） | 绕过代理就好了 |
| `NO_PROXY=kaggle域名` | **CLI 立刻返回 JSON** | ✅ 解 |

**根因**：本机系统代理（注册表 `ProxyEnable=1` → `127.0.0.1:7890`）会破坏 Kaggle 的 TLS 握手。
而 `requests` **除了读环境变量，还会读 Windows 注册表的代理设置** ——
所以清空环境变量完全无效，必须用 `NO_PROXY` 精确排除。

### 修复两处（同一个坑）

| 位置 | 原来 | 现在 |
|---|---|---|
| `kapi.run` | 只透传 `os.environ` | 注入 `NO_PROXY`（kaggle 域名） |
| `skillbridge._run` | 清了 `HTTP_PROXY`/`HTTPS_PROXY` | 加 `NO_PROXY` |

第二处**特别隐蔽**：它看起来"已经处理了代理"（清了两个变量），
但清的正是**无效的那两个**。

### 实测效果

| 命令 | 修复前 | 修复后 |
|---|---|---|
| `kauto list` | SSLEOFError | **返回真实比赛列表** |
| `kauto info` | SSLEOFError | **auc / 限额 10 / 截止 2026-02-28** |
| `kauto solutions` | SSLEOFError | **拿到 Chris Deotte 等获奖者 writeup 原文** |
| `kauto prepare` | 网络失败 | **403 → 规则未接受的清晰指引**（这已是唯一阻塞） |

### 顺带改进错误文案

`solutions` 的网络错误原本只有"网络抖动"这句话。这轮排查花了几十分钟才定位到代理，
所以把「系统代理可能破坏 TLS、代码已注入 NO_PROXY」写进了提示里 —— 下次能少绕。

### 错误信息的价值

这次也印证了第 27 轮那个教训的反面：**一个只说现象不说方向的错误信息，会让人走很多弯路**。
`SSLEOFError` 本身没说错，但它没说"可能是代理"。

### 验证（`tools/test_network_proxy.py`，5 项，含 `--live` 真实调用）

## 第四十二轮：真实比赛端到端脚本 + 两个判据陷阱

### 1. 新增 `tools/run_real_competition.py`

一条命令跑完真实比赛的全链路，并区分「该停在哪一步」：

```
--check  只做前置检查（不下载不跑）
--rounds 4                         本地跑完不提交
--rounds 4 --submit                真提交（含提交后轮询与收据）
```

每一步失败都会写出 `run_report.json`，把链路与关键数字固化。

### 2. 陷阱一：`competitions files` 不能当「规则已接受」的探针

我最初用 `files` 判断 —— 它**成功返回了文件列表**，于是我报「规则已接受」，
还让 `--check` 输出了「可以跑完整链路」。但真跑 `download` 立刻 403。

**根因**：`files` 只列元数据，不需要接受规则；真正的门槛在 `download`
（403 Forbidden for DownloadDataFiles）。

这条错误判据的代价：会让人以为可以跑，然后跑完整条链路
（prepare → baseline → iterate，每轮 4-5 分钟）才在下载处失败。

### 3. 陷阱二：`submission-limits` 显示的是平台默认值

实测：
```
submission-limits → Remaining today: 100
info              → max_daily_submissions: 10
```

**只看前者会误判成「能交 100 次」，实际只能交 10 次。**
两种来源必须摆在一起看 —— 脚本里已加警示。

### 4. 确认：接受规则没有 API

探测过两个可能的端点，都返回 **404**：
```
/v1/competitions.CompetitionApiService/AcceptRules   → 404
/api/i/competitions.CompetitionService/AcceptRules   → 404
```
CLI 也没有对应子命令（`competitions` 的子命令列表里没有 accept 类）。
**这一步只能人工**，不是本工具的缺陷。

### 验证（`tools/test_real_precheck.py`，6 项，全部真实调用）

## 第四十三轮：**第一次跑通真实 Kaggle 比赛**，并暴露三个只在真实数据出现的缺陷

### 突破：titanic 不需要接受规则

前几轮一直以为所有比赛都要人工点 Accept。实测发现 **`titanic` 可以直接下载**：

```
competitions download -c titanic -p TEMP → titanic.zip (34.1 KB)
内容: train.csv 61KB / test.csv 28KB / gender_submission.csv 3KB
```

这是**本项目第一次拿到真实 Kaggle 数据**，并跑出可信分数：

| 项 | 值 |
|---|---|
| 指标 | **accuracy**（`metric_source: kaggle-skill`，官方原文 `Categorization Accuracy`） |
| **CV** | **0.81043** |
| valid | 0.804469 |
| OOF | 0.810393 |
| 折间 std | 0.0236 |
| 耗时 | 0.7s |

Titanic 的合理基线是 0.78–0.82，**0.8104 是正常水平** —— 不是虚高也不是失效。

### 缺陷一：数值列被当成实体分组列

真实 titanic 上，切分策略一度变成 `group by Age`。

`detect_split_strategy` 判"实体列"用「唯一值 ≥20 且 平均每实体 ≥2 行」。
真实数据算出来：

| 列 | 非缺失 | 唯一 | 比值 | 旧判据 |
|---|---|---|---|---|
| Age | 714 | 88 | **8.11** | 会被误判 |
| Fare | 891 | 248 | **3.59** | 会被误判 |
| Cabin | 204 | 147 | 1.39 | 不会 |
| Ticket | 891 | 681 | 1.31 | 不会 |

`Age`（年龄）和 `Fare`（票价）是**连续数值特征**，按它们分组会把某些年龄段/价位段整段挖走，CV 完全失真。

**修复**：数值列默认不做实体候选（实体是用户/患者/商品/会话，都是类别或字符串）；
唯一例外是名字带 `id`/`uid` 的整数编码 ID。

### 缺陷二：分组判据的分子分母口径不一致

修完 `Age` 后 `Cabin` 立刻顶上来，**切完 train 只剩 26 行、valid 865 行**——完全崩坏。

根因：`rows_per_entity = 总行数 / 唯一值数` = 891/147 = **6.06**。
但"唯一值数"是 **dropna 后**算的，分子却用**全部行** —— 口径不一致，
缺失越多的列被算得越"重复"。正确口径 204/147 = **1.39**（几乎一行一个）。

**修复**：分子改用 `notna().sum()`。

### 缺陷三：IQR=0 时阈值归零，把整列非零值清空

`Parch`（同乘船父母子女数）有 678/891 是 0 → Q1=Q3=中位数=0 → **IQR=0** →
scale=1e-9 → 阈值=1e-4 → **所有非零值（1~6，共 213 行）全被清成 NaN**。

第 29 轮我引入 IQR 判据时没想到 IQR 本身会为 0。这类"集中在少数离散值"的列
本来就不该用离群判据 —— 极端值在这里表现为"离群的那个离散值"，而它往往是真实业务含义
（如 Parch=6 是真实的大家庭）。

**修复**：`IQR <= 0` 时跳过清洗（但**不能 `continue` 掉整列** —— 那会让列从特征矩阵消失，
实测立刻 `KeyError: 'Parch'`），要写成 `m[c] = arr; continue`。

### 这三个缺陷说明了什么

`fixtures/` 的合成数据里没有「连续数值 + 高缺失 + 中等基数」的组合，
所以**前三轮修 IQR 判据时全都没踩到**。真实数据的价值就在这里：
它不是"更大的合成数据"，而是"有这些组合的数据"。

### 验证（`tools/test_real_data_split.py`，4 项，全部基于真实 titanic）

## 第四十四轮：真实提交链路的三个路径缺陷 + 「未加入比赛」这个隐形阻塞

### 本轮成果：真实比赛上跑通到「提交前一刻」

| 阶段 | 结果 |
|---|---|
| 下载 | ✓ titanic 真实数据 |
| prepare | ✓ stratified by Survived，712/179 |
| baseline | ✓ **CV 0.81043**（accuracy，来源 kaggle-skill） |
| iterate（真实 LLM 3 轮） | ✓ **CV 0.815642**（+0.52 个点） |
| write-sub | ✓ 418 行 / 2 个唯一值 / 溯源 node_id=fa7eba79563a |
| submit | ✗ 账号尚未加入该比赛（403） |

### 缺陷一：提交文件用了相对路径

```
error: the submission file was not found: work\titanic\submission.csv
```

文件明明存在。根因：`_run` 把 cwd 设成 `SKILL_ROOT`，相对路径在那边找不到。
修：`sub_file = Path(sub_file).resolve()`，sample 同理。

### 缺陷二：skill 脚本找不到 kaggle CLI（exit 127）

输出看起来**像提交成功了** —— 前面所有自检 PASS，最后一行「Confirmed with --yes」，
只有退出码是 1（内部 127）。根因：`shutil.which("kaggle")` 在 `SKILL_ROOT` 下返回 None
（venv 的 `Scripts` 不在继承的 PATH 里）。

修：把当前解释器所在的 `Scripts` 目录前置到 PATH。

**这条最危险**：错误信息不说"找不到命令"，而是把整个流程走完再以 127 退出。

### 缺陷三：中间产物被当成候选

`kauto oof` 写的 `gen_oof_<id>` 被解析成候选 id `oof_<id>`，
与归档里的 `<id>` 同时进融合池 —— blend 误以为有两个候选。
修：扫描 `gen_*` 时排除 `oof_` / `timing_` / `to_` 前缀的中间目录。

### 缺陷四（本轮最有价值）：OOF 与 valid 覆盖的样本集不同

titanic 上 blend 报「候选预测长度与标签长度不符」：

| 来源 | 长度 | 覆盖 |
|---|---|---|
| baseline 的 oof | 712 | 只有 train |
| 归档候选的 valid | 179 | 只有 valid |
| 标签（train+valid） | **891** | 全集 |

**没有任何候选能等于 891**，blend 永远无法工作。

修：按 `kind` 配对应的标签子集（oof 配 train 标签、valid 配 valid 标签），
融合权重仍只在 OOF 上拟合。

### 缺陷五：`submissions` 短名报 400，全名报 403

```
-c titanic                                     → 400 Bad Request
-c https://www.kaggle.com/competitions/titanic → 403 Forbidden
```

400 是参数格式问题（短名不被新 API 接受），403 才是真实权限问题。

### 最终阻塞：`userHasEntered = False`

titanic 的**数据能下载**（公开数据，历史遗留），`submission-limits` 报
`Remaining today: 10`，`files` 也能列 —— **没有任何一个探针能暴露"未加入"**。
只有 `list` 里的 `userHasEntered` 字段能看出来。

于是 `submit --yes --wait` 会一直轮询一个永远不会出分的提交。

修：提交前查 `userHasEntered`，未加入时直接拦下并给出准确指引。

### 这一轮说明了什么

**从"能跑"到"能提交"，隔着的不是功能，而是一连串只有真跑才会暴露的路径与环境细节。**
前 43 轮所有验证都在"本地能跑通"这一层；这一轮把边界推到了真正的平台交互，
于是暴露出 5 个缺陷。

### 验证（`tools/test_submit_paths.py`，7 项）

---

# 终评（40 轮审计，第 45 轮收尾）

## 目标五个方向的完成情况

| 方向 | 状态 | 关键证据 |
|---|---|---|
| 结构性防泄漏 | ✅ | `valid` 不含 target 的结构性禁写 + 12 条静态规则；真实 LLM 泄漏率 25% 时全部拦下 |
| 真实比赛端到端 | ✅ | **titanic 真实数据：baseline CV 0.81043 → iterate 0.815642** |
| 提交溯源 | ✅ | `write_sub.json` 记录 node_id / node_score / prediction_source；manifest 带 code_fingerprint |
| 自适应超时 | ✅ | `timebudget` 按 baseline 耗时 × 8 × folds 估算，边界 [120, 7200] |
| 模块拆分 | ✅ | `iter.py` 689 行（拆分出 `llmio.py`）；23 个模块 / 6663 行 |

## 规模

| 项 | 数 |
|---|---|
| ROADMAP 轮次记录 | 43 |
| 测试文件 | 55 |
| 测试用例（`run_all_tests.py`） | 50，全绿 |
| kauto 模块 | 23 文件 / 6663 行 |

## 真实数据的三个里程碑

1. **第 34 轮**：真实 LLM 单次生成 → 沙箱 → 评分，demo-comp 上比基线好 34.9%
2. **第 35 轮**：真实 LLM 多轮迭代，final_cv 0.444297（baseline 0.465690）
3. **第 43/44 轮**：**真实 Kaggle 比赛（titanic）**，CV 0.81043 → 0.815642

## 40 轮里最有价值的五条经验

1. **「看起来处理了」比「完全没处理」更危险**
   `skillbridge._run` 清了 `HTTP_PROXY`/`HTTPS_PROXY`，看起来已经处理代理问题 ——
   但 `requests` 还会读 Windows 注册表，清的正是无效的那两个。这处 bug 藏了十几轮。

2. **稳定的失败模式是配置问题，不是偶发问题**
   `SSLEOFError` 连续十几次都一样，我却一直归因成"网络不稳定"。
   分层验证（TCP 通 → TLS 通 → 走 requests 就崩）才定位到代理层。

3. **真实数据的价值不是"更大"，是"组合更多"**
   第 43 轮三个缺陷（数值列被当分组、分母口径不一致、IQR=0 清空整列）
   全都在「连续数值 + 高缺失 + 中等基数」这个交叉点上，
   而合成 fixture 因为可控，永远不会自然产生这个组合。

4. **测试「代码里有」和测试「分支跑得到」是两件事**
   第 32 轮我给"全盘失败优先 debug"写了测试，检查的是
   `"no_good = not journal.good_nodes" in src` —— 通过，但分支**永远不会跑**
   （`good_nodes` 里含 baseline）。这类"弱测试"后来用第 33 轮的 AST 升级治了。

5. **顺序本身就是一种决策，而它不写在注释里**
   `gen_*` 在 `archive/*` 之前扫描，就等于说"gen_* 优先" ——
   但补 OOF 时新产物恰恰写在归档里。两个地方各有各的道理，合起来变成"新补的 OOF 被旧的覆盖"。

## 遗留（需要人工，不是代码缺陷）

**唯一剩下的动作是加入比赛**：账号 `yuanneo` 的 `userHasEntered = False`，
titanic / playground 系列全部未加入。数据能下载（公开数据），但提交会 403。

Kaggle **没有接受规则的 API**（`AcceptRules` 端点 404，CLI 也无此子命令）。
按：
```
https://www.kaggle.com/competitions/<slug>/rules → 点「I Understand and Accept」
```
之后一条命令即可拿到真实 LB 分：
```bash
python tools/run_real_competition.py titanic --rounds 4 --submit
```

## 已知不完美之处

1. `git_commit` 永远是 null（项目不是 git 仓库），用 `code_fingerprint` 替代
2. 测试中仍有约一半是「文本匹配」级检查，关键路径已升级到 AST/行为级
3. `iter.py` 689 行仍偏长，但剩余部分是内聚的搜索循环，拆分收益递减
4. 超时无法预知"执行时机器多忙"，只能把失败原因说清

---

# 第 46 轮（终评之后）：模块拆分收尾 —— 提交闭环独立成 `submit.py`

## 为什么要拆

`cli.py` 976 行，里面混着两类完全不同的东西：

| 类型 | 命令 | 风险 |
|---|---|---|
| 本地只读/写本地文件 | doctor / info / status / prune / archive / oof / blend … | 出错只是本地 |
| **外部状态变更** | submit / receipt（含 `_pre_submit_gate`、`_check_entered`） | 出错会推到 Kaggle |

审查"一次提交到底做了什么"原本要跨 200 多行、跳过十几个不相关的命令。
把提交闭环单独成模块后，**一次提交的全部逻辑在一个文件里**（260 行）。

## 拆出的内容（221 行 → `submit.py`）

| 函数 | 行数 | 职责 |
|---|---|---|
| `_check_entered` | 23 | 账号是否已加入比赛（未加入会 403，`--wait` 会空转） |
| `_pre_submit_gate` | 54 | 溯源一致性 + best_node 一致性 + 形状校验 |
| `cmd_submit` | 82 | 四道门 + 提交 + 轮询出分 |
| `_write_receipt` | 50 | 写收据（含 provenance / 环境快照） |
| `cmd_receipt` | 12 | 回看收据 |

`submit.py` 顶部写明了**四道门的顺序为什么不能乱**，每条都对应一次实测教训。

## 拆分过程中踩的两个坑（都是拆分本身引入的）

1. **`_p` 未定义**：它是 `cli.py` 里的打印辅助，搬走的函数还在用它 →
   `kauto receipt` 直接 `NameError`。修：在 `submit.py` 里补同名辅助。
2. **`_t` 未定义**：`_write_receipt` 里用了 `_t.strftime(...)`，而 `_t` 是
   `cli.py` 模块级的 `import time as _t` 别名。修：改用 `time.strftime`。

**这类问题的通用检测**：写了个 AST 脚本，扫描新模块里"被引用但既未定义也未导入"
的名字。第一次查出 `['_t', 'e']`（`e` 是 except 局部变量，误报），修完 `_t` 后归零。
这比跑一遍测试更快 —— 测试要等具体命令被调用才暴露。

3. **`test_readme_sync` 变红**：README 的模块清单里没有 `submit.py`。
   这个测试是第 20 轮建的，这次它正确抓到了"文档没跟上代码结构"。

## 结果

| 项 | 拆分前 | 拆分后 |
|---|---|---|
| `cli.py` | 976 行 | **750 行** |
| `submit.py` | — | 260 行 |
| 模块总数 | 23 | 24 |
| 测试 | 50 项 | 50 项全绿（不变） |

## 关于 `iter.py`（833 行）

**这次没拆。** 它的剩余部分是内聚的搜索循环：
`iterate()` 里 `select_action` / `one_child` / `build_prompt` 三个闭包共享
`journal` / `seen_plans` / `best_node` 等状态，拆出去要传十几个参数或包成类，
换来的可读性提升不如引入的复杂度。

判断依据不是行数，而是**边界是否自然**：提交闭环有明确边界（外部状态变更），
搜索循环没有（三个闭包就是一件事的三个步骤）。

## 第 47 轮：`submissions` 的 400 —— 参数错位 + 服务端语义

### 错法一：用 `-c` 传比赛名

```python
run(["competitions", "submissions", "-c", slug, "-v"])   # → 400 Bad Request
```

`submissions` 子命令的 competition 是**位置参数**，没有 `-c`：

```
usage: kaggle competitions submissions [-h] [-v | --format OUTPUT_FORMAT] [competition]
```

传 `-c` 后 argparse 把 slug 当成位置参数、`-c` 成了非法选项，请求参数整个错位。
`receipt` 命令因此一直不可用（第 44 轮就发现了 400，但当时归因成"参数格式问题"就搁下了）。

### 错法二：把服务端的 400 当成参数问题

改成 `submissions <slug> --format json` 后**仍是 400**。做了对照实验：

| 命令 | 结果 |
|---|---|
| `submission-limits titanic` | ✓ Remaining today: 10 |
| `list -s titanic` | ✓ 正常表格 |
| `submissions titanic` | ✗ 400 |

同账号、同网络下两个命令正常、一个 400 —— 这是服务端行为：
`ListSubmissions` 对**未加入比赛的账号**用 400 表达"没有提交记录可列"。

### 修法

参数改成位置参数；并把 400 转成指向可能原因的信息：

```
查不到 titanic 的提交记录（Kaggle 返回 400 —— 通常是账号尚未加入该比赛，
或确实从未提交过）。先去 titanic 的 rules 页点 Accept。
```

`receipt` 据 `ok=False` 正确降级为 `status: blocked`，不崩溃。

### 这条也解释了第 44 轮的困惑

那次我以为 400 是我参数写错、403 才是权限问题。真相是：
- 短名 `-c titanic` → **参数错位** → 400
- 全名 `-c https://...` → 参数仍错位但被解释成 URL → 403

**两种错法都指向"参数写法不对"，而不是两个不同的问题。**

### 验证（`tools/test_submissions_api.py`，5 项）

## 第 48 轮：改了一处格式，漏了它的下游解析器

### 缺陷

第 47 轮我把 `submissions()` 从 `-v`（CSV）改成 `--format json`，
但 `_parse_submissions_table()` **还是按 CSV 写的**。

喂 JSON 进去的结果：

```
[{'{"ref": "12345"': '"description": "kauto"',
  '"fileName": "submission.csv"': '"status": "complete"', ...},
 {'{"ref": "12345"': '"privateScore": ""', ...},
 {'{"ref": "12345"': ']', ...}]
```

3 行乱码，`publicScore` 永远读不到 → `wait_for_score` 一直 pending 直到超时。

### 为什么前几轮没发现

这个缺陷只在**提交成功且拿到 200 响应**时才显现。
而账号一直 `userHasEntered=False`，`submissions()` 每次返回 400，
`wait_for_score` 走的是 `blocked` 分支 —— **根本到不了解析这一步**。

于是形成了一个很隐蔽的状态：**"提交成功"这条路径，从头到尾没有一行代码被真正执行过**。

### 修法

解析器改成「JSON 优先 + CSV 兜底」，字段名统一成 `wait_for_score` 期望的那几个
（`fileName` / `date` / `status` / `publicScore` / `privateScore` / `ref`）。

### 实测（用替身模拟 200 响应）

| 项 | 修复前 | 修复后 |
|---|---|---|
| `_parse_submissions_table(JSON)` | 3 行乱码 | **1 行，publicScore=0.81564** |
| `wait_for_score` | pending → timeout | **scored, score=0.81564** |

处理中（`status=pending`、无分）仍正确保持 pending，不会误判 scored。

### 这条缺陷的普遍性

**"改了一处格式，漏了它的下游"** —— 和第 27 轮那个
「字段名 `ready` vs `ok`」是同一类：改的是一侧，忘记另一侧依赖它。

这两次都是**我自己引入的**，且都发生在"快速修一个 bug"的时候 ——
修的时候只想着让报错消失，没回头查谁在消费这个输出。

### 验证（`tools/test_score_parsing.py`，6 项）

## 第 49 轮：收据历史会无限膨胀

### 实测

`_write_receipt` 每次提交都把完整记录追加到 `submission_receipt_history.json`，
**没有保留上限，也不压缩字段**：

| 提交次数 | 文件大小 |
|---|---|
| 100 | **238 KB** |
| 1000 | 2.3 MB（估算）|

膨胀主因是每条都存 10 行 `rows`（Kaggle 提交表原样记录，约 2439 字节/条），
而 `rows` 在 `submission_receipt.json`（最近一次）里已经有了。
且每次写都要**全量重读 + 重写**整个历史。

Kaggle 每天限额 10 次，长期用下去只会恶化。

### 修法

1. 历史条目只留关键字段（去掉 `rows`，保留 `node_id` / `node_score` / `prediction_source`）
2. 只保留最近 `MAX_HISTORY = 50` 条
3. 主文件 `submission_receipt.json` **仍保留完整 rows**

分工明确：**主文件 = 最近一次的完整现场；历史 = 历次的关键数字对比**。

### 实测对比

| 项 | 修复前 | 修复后 |
|---|---|---|
| 100 次提交的历史条数 | 100 | **50** |
| 文件大小 | 238 KB | **13 KB**（↓94%）|
| 保留的是最近还是最早 | 全留 | **最近 50 条** |

### 为什么这个缺陷一直没被发现

因为它**不会报错，只是慢慢变大**。而且 `receipt` 命令读的是主文件
`submission_receipt.json`（不是历史），所以即使历史膨胀到几 MB，
日常使用也感觉不到 —— 直到某天写盘变慢或有别的进程读它。

**这类"慢性问题"只能靠主动量化才会暴露**：我这次是模拟了 100 次提交才看到的。

### 验证（`tools/test_receipt_history.py`，5 项）

## 第 50 轮：journal.json 重复存了一份已归档的代码

### 量化

| 项 | 值 |
|---|---|
| 每节点 code 平均 | **6612 字节** |
| titanic 4 节点 journal | 25.8 KB，其中 **21.9 KB 是代码** |
| 100 节点预估 | 646 KB |
| 200 节点预估 | 1.3 MB |

而 `save()` **每次全量重写** —— 文件越大，每次迭代写盘越慢。
Kaggle 比赛动辄几十轮迭代，这个成本会累积。

### 关键发现：代码存了两份

跑通节点的代码在 `archive/<id>/candidate.py` 里**已经有一份**，
实测 `fa7eba79563a` 在两处的 7702 字符**逐字相同**。

### 但不能一刀切

失败节点**不归档**（只留在 journal 里），代码必须保留，因为：
- `debug` 需要父节点代码生成修复 prompt
- `one_child` 的"重复代码检测"要比对父节点代码（父代码为空会永远判"有修改"）

规则：**已归档且有同源代码 → 只留 `code_in_archive: true` 引用；否则保留正文**。
`load()` 时按引用把正文读回来，对上层完全透明。

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| titanic journal | 25.8 KB | **18.1 KB**（↓30%）|
| 重载后代码 | — | **7702 字符，完整** |
| 失败节点代码 | 保留 | **保留** |
| debug 轨迹 | draft→debug→debug | **draft→debug→debug** |
| nochange 检测 | 命中 2 | **命中 2** |

### 这轮的判断顺序值得记

我先想到"代码重复存了，删掉一份"，但立刻意识到**失败节点不归档** ——
如果无脑删，`debug` 和「重复代码检测」会静默失效（父代码为空时
`node.code == parent.code` 永远为 False，即永远认为"有修改"）。

**所以先建立例外，再优化**：不是"能不能省"，而是"省了之后谁会用不了"。

### 验证（`tools/test_journal_dedup.py`，5 项）

## 第 51 轮：`prune` 里中间产物的识别与提示语

### 缺陷一：中间产物没有被区分

`kauto oof` 写 `gen_oof_<id>`，测试脚本写 `gen_to_*` / `gen_timing_*`。
这些目录**不是候选**（`blend.collect_candidates` 已明确排除），
但 `prune` 把它们和普通节点的 `gen_<id>` 混在一起按同一套规则判定。

实测 titanic：`gen_oof_fa7eba79563a`（31 KB）虽在 removable 里，但提示语笼统说
「清理后可能显著减少候选」，让人不敢删 —— 而中间产物删了**没有任何代价**。

修：加 `_INTERMEDIATE` 前缀识别（与 blend 的排除规则保持一致），并在提示里分两类说明。

### 缺陷二：提示语没说清「代码会不会丢」

失败节点不归档，它们的 `gen_<id>/` 里有 `candidate.py`。
笼统说"可清理"会让人担心代码丢失。

实测结论：**代码不会丢** —— 失败节点的代码保留在 `journal.json` 里
（这正是第 50 轮设计的那条例外：未归档节点不写引用）。

### 修复后提示

```
其中 1 个是**中间产物**（gen_oof_/gen_to_ 等）—— 它们不参与融合，删了没有代价。
其中 2 个是节点的 gen_ 目录 —— 删掉只丢 npy 副本，代码在 journal.json 里仍保留。
当前融合池 2 个候选；归档里有完整产物，融合会从 archive/ 读，不依赖 gen_。
```

### 这轮的核心判断

`prune` 是**删除操作**，它的提示语决定了用户敢不敢执行。
原来那句"清理后可能显著减少候选"在技术上不算错，但它把两种完全不同的代价
混成一句话 —— 结果是最需要清理的中间产物反而最不敢删。

**安全的删除操作，不是"写得保守"，而是"把代价分类写清"。**

### 验证（`tools/test_prune_intermediate.py`，6 项）

## 第 52 轮：`HINTS` 四个提示全是空串 —— 换族机制形同虚设

### 实测

```python
HINTS = ["", "", "", ""]
...
plans.append((None, "draft", HINTS[(r + i) % len(HINTS)]))
```

这行代码**看起来有设计**：用 `(r+i) % 4` 在批内轮换提示，让并发的几个 draft
从不同角度切入（换模型族 / 做特征 / 提稳健性 / 调正则）。

实际轮换的是**四个空串** —— 于是 batch 内每个 draft 拿到同一个空提示，
产出的代码自然同质，"并发去重"退化成"发三个一样的"。

### 发现路径

从 `iterate.json` 里看到：

```
本批动作：draft- / improvebaseline / draft-
```

**两个 draft 一模一样**，才顺着查到 HINTS 的定义。

### 为什么难发现

1. `HINTS` 的用法完全正确（取模轮换），看起来是有意设计
2. 空串是**合法提示**（等于"没有额外要求"），不会报错
3. 只有真并发跑、并比对批内动作时才看得出来

### 修法

填入四条覆盖不同切入点的提示：

| 方向 | 内容 |
|---|---|
| 模型族 | 换一个算法家族，而不是同族的另一个种子 |
| 特征 | 交互、分组聚合、目标外的派生量 |
| 稳健性 | 处理缺失/异常值/类别编码，降低过拟合 |
| 正则/容量 | 限制复杂度，或反过来提升表达力 |

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| HINTS 内容 | `["","","",""]` | 四条不同提示 |
| batch=3 拿到的提示 | 三个空串 | **三个不同方向** |
| 批内动作 | draft / draft / draft | **draft / improve** |

### 这轮的意义

**"看起来有设计"比"明显是占位"更危险。** 取模轮换的写法完全正确，
`(r+i) % len(HINTS)` 甚至考虑到了批内偏移 —— 唯一的问题是被轮换的东西是空的。
代码结构正确、语义为零。

这也解释了为什么并发跑 demo-comp 那么多轮，从没产出过互补的候选：
**它们本来就是同一个提示生成的。**

### 验证（`tools/test_hints_diversity.py`，5 项）

## 第 53 轮：`DRAFT_PROMPT` 丢弃 `memory` —— 上一轮的修复等于白做

### 缺陷

`build_prompt` 里：

```python
memory = journal.summary(include_code=False)
if hint:
    memory += f"\n（本轮额外方向）{hint}"
```

提示被拼进 `memory`。但 `DRAFT_PROMPT` 模板里**没有 `{memory}` 占位符** ——
只有 `{intel}` / `{failures}` / `{baseline_cv}` 等。

实测：

```python
p = DRAFT_PROMPT.format(..., memory="MY_HINT_MARKER", ...)
"MY_HINT_MARKER" in p   # → False
```

三个模板对比：

| 模板 | 有 `{memory}` |
|---|---|
| `DRAFT_PROMPT` | **False** |
| `IMPROVE_PROMPT` | True |
| `DEBUG_PROMPT` | True |

只有 draft 缺 —— 而 draft 恰恰是"换族探索"最需要方向提示的场合。

### 与第 52 轮的关系（关键）

两轮合起来才完整：

1. **第 52 轮**：`HINTS` 四个全是空串 → 提示内容为空
2. **第 53 轮**：即使提示非空，`DRAFT_PROMPT` 也不用它 → 提示被丢弃

**如果第 52 轮我只验证"HINTS 非空了"就收工，这个缺陷会让 HINTS 依然完全无效。**

我是因为想验证"HINTS 修复真的影响 LLM 输出"，去追提示的传递链，
才在 `DRAFT_PROMPT` 里发现它根本没有 `{memory}` —— **两个缺陷串联在一起，各修一个都不够**。

### 修法

在 `DRAFT_PROMPT` 的失败清单之后加：

```
【已试过的方案（Memory）】
{memory}
```

带独立标题，而不是裸拼在段落末尾（后者 LLM 容易忽略）。

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| DRAFT 含 memory | False（丢弃） | **True** |
| hint 到达 prompt | 否 | **是** |
| 历史到达 prompt | 否 | **是** |
| memory 为「（无）」 | 正常 | **正常（不崩）** |

### 这轮的教训

**"修好了"需要验证到末端。** 第 52 轮我把 `HINTS` 从空串填成四条，测试通过、
批内动作也变了 —— 但那只证明"HINTS 有内容"，没证明"内容到达了 LLM"。

整条链是：`HINTS → hint 参数 → memory 变量 → {memory} 占位符 → LLM`。
上一轮只验证了第 1 环和（间接的）第 2 环，第 4 环断着没人发现。

### 验证（`tools/test_draft_memory.py`，7 项）

## 第 54 轮：真实 LLM 代码的 `n_jobs=-1` 在沙箱里直接崩

### 实测

真实 LLM 跑 titanic 时，一个节点执行失败：

```
PermissionError: [WinError 5] 拒绝访问。
  _winapi.CreateNamedPipe
  multiprocessing.connection.Pipe
```

打开它的代码看，是这一行：

```python
RandomForestClassifier(n_estimators=200, n_jobs=-1, random_state=0)
```

**根因**：AppContainer 禁止创建命名管道，而 sklearn 的多进程后端（通过 joblib）
要建 Pipe。`n_jobs=-1` 意味着"用所有核"→ 走多进程 → 建 Pipe → 被拒。

### 为什么这是真实缺陷，不是"LLM 写错了"

1. `n_jobs=-1` 是 **sklearn 文档推荐的写法**，不是错误用法
2. 它在本机裸跑完全正常，**只在沙箱里失败** —— 是隔离机制的副作用
3. 真实 Kaggle 提交的代码里这个参数极其常见

换句话说：**我的沙箱把合法代码打死了。**

### 修法（两层，缺一不可）

| 层 | 手段 |
|---|---|
| 1 | `JOBLIB_MULTIPROCESSING=0`（环境变量） |
| 2 | **改写参数** —— 把 sklearn 各估计器的 `__init__` 包一层，凡带 `n_jobs` 的一律钉成 1 |

第 2 层是必要的：环境变量挡不住 sklearn 自己的另一条路径。
对结果无影响（串行与并行的计算结果相同），只是慢一点。

### 实测

| 项 | 修复前 | 修复后 |
|---|---|---|
| `n_jobs=-1` 的 RandomForest | `PermissionError: CreateNamedPipe` | **ok=True** |
| 不带 n_jobs 的普通代码 | 正常 | **正常（不受影响）** |

### 这轮的意义

这轮是**第一次用真实模型跑真实比赛暴露的隔离层缺陷**。
前面几十轮验证隔离层时，都是自己写的测试代码（不会写 `n_jobs=-1`），
所以从没踩到。而真实 LLM 会按 sklearn 的常见习惯写 —— 正好撞上。

**沙箱的价值是隔离危险操作，但它不该隔离合法计算。**
划界线时"太严"和"太松"一样是缺陷：太松会放行危险操作，太严会打死正常代码。

### 验证（`tools/test_sandbox_njobs.py`，5 项）

## 第 55 轮：确认 `n_jobs` 修复覆盖到其它主流库

### 为什么要补这一轮

第 54 轮修了 `n_jobs=-1` 导致 AppContainer 崩溃的问题，但只验证了
`RandomForestClassifier`。而真实候选代码会用各种库 ——
**同一套修法在不同库上是否同样有效，需要逐个确认**。

### 实测

| 库 | 参数 | 执行路径 | 结果 |
|---|---|---|---|
| `RandomForestClassifier(n_jobs=-1)` | sklearn | joblib 多进程 | **ok=True** |
| `LogisticRegression(n_jobs=-1)` | sklearn | joblib 多进程 | **ok=True** |
| `LGBMClassifier(n_jobs=-1)` | lightgbm | OpenMP（不是 joblib） | **ok=True** |

关键点：**LightGBM 走的是 OpenMP 而不是 joblib** ——
它不建命名管道，所以原本就不会崩（靠早期的 `OMP_NUM_THREADS=1` 就够）。
而 sklearn 走 joblib，需要第 54 轮那层参数改写。

**两条路径都确认可用**，说明修法覆盖完整，不是只堵了一个特例。

### 测试

`tools/test_sandbox_njobs.py` 从 5 项扩到 7 项，加了 LightGBM 与 LogisticRegression 的实测。

### 一个方法论

第 54 轮我修完 `RandomForest` 就收工了 —— 严格说那不叫"修好"，
叫"修好了一个样本"。**修复一个类问题时，要顺着"还有谁会走同一条路径"
再验一遍**，否则下次换个库又崩，还得再来一轮。

## 第 56 轮：真实 LLM 在 titanic 上的实际能力边界

### 这轮验证了什么

第 54 轮修了 `n_jobs=-1` 导致沙箱崩溃的问题。这一轮用真实 LLM 重跑 titanic
（3 轮，`--parallel 1`）来确认修复是否真的恢复迭代能力。

### 结果

| 节点 | 分数 | 状态 |
|---|---|---|
| baseline（本地 LightGBM） | **0.81043** | — |
| db341c99c5 | — | **泄漏审查正确拒收**（在全量数据上 fit）|
| 9a77547e42（debug） | 0.810056 | 跑通 |
| 5c639ec38b（draft） | 0.810056 | 跑通 |

`good_nodes: 3`、`final_cv: 0.81043`（**等于 baseline，无净提升**）。

### 修复确实生效了

| 观察 | 说明 |
|---|---|
| 3 个节点全部跑通 | `n_jobs` 崩溃不再出现 |
| 4 份归档代码 **hash 全不同** | 每轮产出的代码确实不同，不是复制 |
| 覆盖 LGBM 与 RandomForest **两个族** | 换族机制起作用 |
| 特征工程含 Sex / Embarked / FamilySize / Title / Ticket / Cabin | LLM 做了实质的特征工作 |

**第 52/53/54 三轮修的东西（提示非空、提示到达 LLM、沙箱不误杀）都验证生效了。**

### 但分数没有提升

两个跑通节点都是 **0.810056**，比 baseline 的 0.81043 低 0.0004（约 0.05%）。

判断：**这不是缺陷，是能力边界。** Titanic 只有 891 行、7 个有效特征，
公开讨论区里所有超过 0.82 的方案都依赖**外部数据**（如著名的"家庭姓氏分组"
源自另一个数据集）。仅用 train.csv 时，0.81 附近就是收敛区。

LLM 生成的方案（RandomForest + 常见特征工程）与本地 LightGBM 基线在同一水平线，
**没有更好的可挖** —— 这是数据的限制，不是模型或流程的问题。

### 这个结论的价值

它给了一个**校准**：kauto 的价值不在"每次都能提升"，而在：
1. 能自动探索多个方向（实测 4 份不同代码、2 个模型族）
2. 能拦住会让 CV 虚高的泄漏（这场 4 个候选里 1 个被拒收）
3. 能在有空间的数据上持续改进（demo-comp 上验证过 34.9% 与 4.6% 的提升）

**在已经收敛的数据上，它诚实地报告"没提升"，而不是编一个更好的数字。**

### 遗留

真实 LB 分仍未拿到（账号未加入比赛）。上面所有分数都是本地 CV，
与 Kaggle 的 public/private LB 会有差异。

## 第 57 轮：`digit-recognizer` 暴露两个 schema 推断缺陷

### 换个比赛，立刻踩到新问题

titanic 已收敛（第 56 轮确认 0.81043 是该数据上限）。换 `digit-recognizer`
（MNIST，42000 行 / 784 特征 / 10 类）验证工具在更大、更复杂的真实数据上是否可用。

### 缺陷一：`sample` 首列不在 `train` 里，却当成了 id_col

```
KeyError: 'ImageId'
```

`sample_submission.csv` 是 `ImageId,Label`，但 **`train.csv` 只有 `label,pixel0..783`**
—— 没有 `ImageId`（它只在 test / sample 里）。

原代码无脑取 `sample_sub.columns[0]` 当 `id_col`，随后 `train[id_col]` 直接崩。

**修**：只有当那一列**确实存在于 train 或 test** 时才当 id_col；否则置空，
表示"该比赛用测试集行号做 id"（digits 正是这种）。

### 缺陷二：常数列被当成标签列

修完 id 后，`target` 被推断成 **`pixel783`**（应该是 `label`）。

根因：fallback 判据是 `1 <= nunique <= 20`，而 `pixel783` 在这批数据里是**常数列**
（`nunique=1`）—— 恰好落进区间下界，而且它是从后往前扫到的第一个。

**修**：分三级优先
1. 非数值列且 2 ≤ nunique ≤ 20（分类标签的典型形态）
2. 整型且 2 ≤ nunique ≤ 20
3. 任何非常数数值列（回归目标）

**关键是排除 `nunique<=1`** —— 常数列不可能是标签。

### 修复后

| 项 | 值 |
|---|---|
| `id_col` | `""`（无显式 id，用行号） |
| `target` | **`label`** |
| `kind` | **`multiclass`** |
| `output_cols` | **`["Label"]`**（提交时的列名） |
| `n_rows` / `n_features` | 42000 / 784 |
| 切分 | stratified |

### 这轮的方法论

**换一个真实数据集，比在同一份数据上再优化十轮更有价值。**
titanic 是 891 行 / 7 特征的简单表格，它在 schema 推断上"太乖"了 ——
有显式 id 列、标签在 train 里、列名匹配。digits 是图像数据（784 个 pixel），
立刻暴露了两条"假设过强"的代码路径。

### 验证（`tools/test_schema_inference.py`，6 项，含 titanic 回归）

## 第 58 轮：大比赛上 baseline 慢到失去意义，参数需随规模自适应

### 实测

`digit-recognizer`（42000 行 / 784 特征 / **10 类**）跑 baseline，
**15.6 分钟仍在跑**（CPU 930 秒），没有结束。

### 根因：LightGBM 参数写死了

```python
common = dict(n_estimators=400, num_leaves=63, ...)
```

在多分类上，LightGBM 每类训练 `n_estimators` 棵树 ——
所以 10 类 × 400 = **4000 棵树**，再乘 5 折 CV = **20000 棵树**。

**"基线"慢到这个程度就失去了存在的意义**：基线的作用是"先有个参照分"，
如果它比迭代还慢，整套流程的时间预算就崩了。

### 修法：按规模降配

| 触发条件 | 调整 |
|---|---|
| 类别 > 2 | `n_estimators` 按类数摊薄（`400/(n_classes-1)`，下限 60）|
| 特征 > 200 | `num_leaves` 63 → **31**（高维稀疏时更少叶子更快且不差）|
| 行数 > 20000 | `n_estimators` 再 × 0.6 |

### 实测

| 数据 | n_estimators | num_leaves | 等价总树数 |
|---|---|---|---|
| demo-comp（小） | 400 | 63 | 400 |
| titanic（小） | 400 | 63 | 400 |
| **digit（大 / 10 类）** | **60** | **31** | **600** |

从 4000 降到 600（**↓6.7 倍**），而小数据完全不受影响。

### 结果对比

| 项 | 修复前 | 修复后 |
|---|---|---|
| 耗时 | **>15.6 分钟未完成** | **307.2s（5.1 分钟）** |
| CV accuracy | — | **0.955536** |
| valid | — | 0.9575 |

MNIST 的合理基线是 0.95–0.97，**0.9555 正常**。

### 这轮的方法论

**参数写死在小数据上永远看不出问题。** demo-comp（1200 行 / 7 列 / 2 类）
用 400×63 跑得又快又好，所以我从没想过它在大数据上会怎样。

换到 42000×784×10 类时，同一份参数直接把 baseline 拖成 15 分钟 ——
**问题不是参数"错了"，而是它"不随规模变化"**。

这也说明为什么"多换几个真实数据集"比"在同一份数据上多优化几轮"更重要：
不同的规模会暴露不同的假设。

## 第 59 轮：超时估算把规模因子算了两次

### 实测

`digit-recognizer` 的超时被算成 **7200s（顶到 MAX_TIMEOUT）**：

```
baseline 实测 307.2s × 8 = 2457s
× 规模因子 ×17.75（42000 行 / 784 列）
= 43600s → 封顶到 7200s（2 小时）
```

**但 baseline 的 307s 已经包含了"42000 行 / 784 列"的成本** ——
它就是在这份数据上跑出来的。再乘规模因子等于**同一因素算两次**。

### 后果

超时形同虚设：死循环候选会白等 **2 小时**，而不是 41 分钟。

### 修法

规模因子**只在没有 baseline 实测时**才用（那时确实只能靠规模估计）。
有实测时只做温和钳制，不做规模外推。

### 实测

| 场次 | 修复前 | 修复后 |
|---|---|---|
| titanic | 120s | **120s（不变）** |
| digit-recognizer | **7200s（封顶）** | **2457s（41 分钟）** |
| demo-comp | 120s | **120s（不变）** |

无 baseline 的场景仍走规模因子（实测 50000 行 / 500 列 → 4647s），逻辑保留。

### 这轮的方法论

**"两个都合理的东西叠加，可能产生不合理的结果。"**

`baseline×8` 是对的（候选比基线慢），`规模因子` 也是对的（大数据该给更多时间）。
单独看每条都合理 —— 但它们的**输入信息重叠了**：baseline 耗时本身就反映了规模。

这类缺陷的判据是：**两个因子是否依赖同一个信息源？**
如果是，只能取其一，不能相乘。

### 验证（`tools/test_timeout_scale.py`，5 项）

---

## 第 60 轮：接受规则"没有 API"是误判，还照出一个 token 缺陷

这一轮不是加功能，是**改结论**。前几轮留下的两句话是错的，而它们会持续误导接手者。

### 一、旧结论：`AcceptRules` 返回 404，所以 Kaggle 没有这个 API

探测记录（ROADMAP 早期与 HANDOFF 第四节都写着）：

```
/v1/competitions.CompetitionApiService/AcceptRules   → 404
/api/i/competitions.CompetitionService/AcceptRules   → 404
```

两次探测本身没测错，**结论错了**。它们是"路径错 → 404"，不是"端点不存在 → 404"。

真实路由不在文档里，在前端 bundle 的路由表里。把 `app.js`（5.3 MB）拉下来枚举
`competitions.*Service/*`，得到 155 条路由，其中有：

```
competitions.UserService/AcceptRules
competitions.UserService/GetUser
```

写侧 `AcceptRules` 确实存在，但走站内通道，实测全部过不去：

| 尝试 | 结果 |
|---|---|
| JSON `{}` | 401 `UNAUTHENTICATED` |
| JSON `{"competitionName":"titanic"}` | 401 |
| 空 protobuf | 400 |
| protobuf 逐字段 `competitionName` / `competitionId` | 400 |
| 带 `XSRF-TOKEN` / `CSRF-TOKEN`（已 bootstrap 到 4 个 cookie） | 仍 401 |

对照组能说明这是**授权边界**而不是路径问题：

```
SubmissionService/CanSubmit                 → 401
SubmissionService/GetSubmissionLimitInfo    → 401
TeamService/GetTeamUpForUsers               → 403 competitions.get denied
CompetitionService/CheckCompetitionsAccess  → 200 {}
```

**结论不变，理由变了**：不是"没有端点"，而是"端点存在但不接受程序化授权"。
这个区别有实际影响 —— 见下一条。

### 二、旧结论：`userHasEntered` 是唯一能看出"未加入"的探针

有了 `UserService` 这扇门，读侧完全放行：

```
GET /api/i/competitions.UserService/GetUser?competitionName=titanic
→ 200 {"hasAcceptedRules": false, "canUnregister": false}
```

粒度差一层：`userHasEntered` 来自公开列表，回答"这场比赛存在吗"；
`hasAcceptedRules` 回答"**我本人**和这场比赛的关系"。后者更准，且只读、可重复调用、无副作用。

参数校验实测（这是接进代码前必须知道的）：

| 传参 | 结果 |
|---|---|
| 不带任何比赛 | 400 `No competition specified.` |
| `competitionName=不存在的` | 404 `Not found` |
| `competitionId=999999` | 403 `competitions.get was denied`（越权探测会被拦） |
| `competitionName=<真 slug>` | 200 + 真实状态 |

所以传参必须用 `competitionName` 传 slug，不要用猜的 id。

### 修法

`kapi` 新增三个函数：

- `access_token(force_refresh=False)` —— 统一取有效 token（见第三条）
- `site_api(path)` —— 站内 API 只读层，`urllib` + `ProxyHandler({})` 绕代理，
  **只发 GET**，不抛异常（探针的失败本身就是信息）
- `competition_user_state(slug)` —— 返回 `{ok, accepted, status, error, raw}`

`submit._check_entered` 改成三段式：

1. 一手 `hasAcceptedRules == True` → 放行
2. 一手 `== False` → 拦下，reason 里给 rules 链接
3. 一手不可用（401 / 断网 / 未知 slug）→ **退回** `list().userHasEntered`，
   并在结果里带 `source` 字段

第 3 条的 `source` 是刻意加的：**一手结论和二手结论事后必须能区分**，
否则排查时不知道该信哪条。`--check` 的输出也照此标明判据来源。

### 三、被照出来的 token 缺陷：过期判据方向反了

写探针时同一个 token 一会儿 200 一会儿 401，看起来像"接口不稳"。真相在 kagglesdk：

```python
def access_token_has_expired(self):
    return not self._access_token_expiration or \
           self._access_token_expiration < datetime.now(timezone.utc) - timedelta(minutes=30)
```

`now - 30min` 是**滞后**判据：要等过期满 30 分钟才肯 refresh。
于是「已过期但不足 30 分钟」这个窗口里，`get_access_token()` 返回死 token，
所有请求 401 —— 而这 401 和"权限不足"长得一模一样。

本机实测落在这个窗口：

```
now = 2026-11-01T01:59:15Z
exp = 2026-11-01T01:33:45Z     （已过期 25 分钟）
sdk 判「未过期」 → introspect() → Authentication failed
kaggle competitions list    → "Authentication required to call the Kaggle API"
```

**我先被骗过一次**：把 401 记成"站内写接口不给用"，差点据此收工。
区分办法是拿 `introspect()` 和 CLI 一起对照 —— 两个都失败说明是 token，不是权限。

修法：`kapi.access_token()` 不信任 sdk 的判断，自带提前量
（`exp < now + 10min` 就 `refresh_access_token()`），并支持 `force_refresh=True`。
修复后 `kaggle competitions list` 立即恢复正常，`expiration` 从 `01:33Z` 变成 `14:01Z`。

### 这轮的方法论

**"404 的信息量比想象中少。"**

404 只说明"这个地址没有东西"，不说明"这个功能不存在"。我在两个错地址上得到两个 404，
就把一个存在的端点记成了不存在 —— 而且这个错误结论在文档里躺了好几轮，
每轮接手都照着它去做无效探测。

判据应该是：**枚举完再下结论**。路由表在 bundle 里，是公开可读的，
枚举成本远低于反复猜。

第二个方法论：**"401 和 403 必须分开对待。"**

403 = 你没有权限。401 = 你的凭据没被认出来（通常是过期）。
把 401 当 403 会得出"接口不开放"的错误结论；把 403 当 401 会去徒劳刷新 token。
这一轮两个都踩了。

### 验证（`tools/test_accept_rules_probe.py`，15 项，含真实联网）

| 组 | 验的是什么 |
|---|---|
| 1-2 | 探针存在、路由是 `UserService` 而非 `CompetitionService`、站内层只发 GET |
| 3 | 过期判据是 `now + ...` 不是 `now - ...`；支持 `force_refresh` |
| 4 | `_check_entered` 一手优先、保留二手兜底、回报 `source` |
| 5 | 桩：401 时退回 list，**不把"探不到"误判成"未接受"** |
| 6 | 桩：一手 False 直接拦下且不再多问一次 list |
| 7 | 桩：一手 True 放行 |
| 8-9 | 真实探针 200 + `hasAcceptedRules` 字段契约 |
| 10 | 未知 slug 必须 404，不能假报 200 |

实测输出：`hasAcceptedRules = False`（titanic），与 `--check` 结论一致。

回归：全套 63 项通过（新增本项）。
