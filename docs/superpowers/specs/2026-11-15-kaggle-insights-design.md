# kaggle_insights 设计（离线进展洞察）

> 状态：按 active goal「拓展新功能持续迭代优化」实现。本地提交，不 push。

## 目的

模型/用户在一条 Kaggle 流水线上跑到一半时，现有工具只能分别看
`kaggle_status`（远程提交列表，需凭据/联网）、`kaggle_receipt`（最近一次提交回执）、
`kaggle_help`（静态阶段说明）。没有一个**离线、只读、一次性**的回答：
「我现在到哪一步了、有没有产物不一致、下一步该调哪个工具」。

新增 `kaggle_insights`：只读 `work/<slug>/` 的本地产物，输出结构化进展 +
可执行的 `next_actions`。不联网、不读 Kaggle 凭据、不消耗提交配额、
不重复 `kaggle_status` 的远程语义。

## 非目标

- 不写任何文件、不训练、不提交、不修改面板 ACTIONS（面板动作是 HTTP 路由，本功能是模型工具）。
- 不联网：不调 `kapi.run` / `skillbridge` / `urllib`。
- 不把「没有本地产物」当成错误：这是合法阶段 `unprepared`。

## 接口

```
CLI:    kauto insights <slug>          -> cmd_insights(args) -> 0
Engine: engine/kauto/insights.py
        def build(slug: str) -> dict
Tool:   kaggle_insights { slug }       -> invoke(deps, ['insights', slug])
```

`kapi.work_dir(slug)` 是唯一路径来源（已含 `safe_slug`）。

## 返回（统一 ok:true；坏文件进 read_errors，不整体失败）

`offline: true`, `slug`, `work_dir`, `exists`（work 目录）,
`prepared`（meta.json）, `submittable`, `notebook_only`, `stage`,
`baseline`（metric / cv_mean / valid_score / higher_is_better /
features_fingerprint / folds 的投影，缺失为 null）,
`iteration`（final_cv / baseline_cv / delta / better_than_baseline /
nodes_total / good_nodes / buggy_nodes / converged 的投影）,
`blend`（ok / gain_vs_best_single / pred_kind 的投影）,
`submission`（exists / bytes / sha256_16 / provenance_source /
provenance_node_id / provenance_matches）,
`receipt`（status / public_score / reason 的投影）,
`stale_predictions`, `blockers`, `read_errors`,
`next_actions`：`[{tool, args, why}]` —— 每项是可直接照抄的工具调用。

## stage 判定（严格按此优先级）

1. `unprepared` —— 没有 meta.json；next = `kaggle_prepare`。
2. `not_submittable` —— meta.submittable 为 false（notebook-only）；
   blockers 点名，next 不含 `kaggle_submit`。
3. `needs_baseline` —— 没有 baseline.json；next = `kaggle_baseline`。
4. `submitted` —— receipt.status == scored；next = `kaggle_leaderboard`。
5. `needs_attention` —— 任一 blocker（sha 不符 / 指纹陈旧 /
   receipt blocked|failed|timeout）；next 指向修复工具。
6. `needs_submission` —— 没有 submission.csv；next = `kaggle_write_sub`。
7. `ready_to_submit` —— 其余；next = `kaggle_validate` → `kaggle_submit` → `kaggle_receipt`。

## 一致性检查（复用已落盘的事实，不重算模型）

- `submission_provenance.json.submission_sha256_16` 与
  `sha256(submission.csv)[:16]`：不符 → `provenance_matches=false` + blocker。
- `baseline.json.features_fingerprint` 与
  `best_test_pred.npy.meta.json` / `blend_test_pred.npy.meta.json`
  的 `features_fingerprint`：不符、缺 sidecar、sidecar 损坏或指纹为 `null`
  → 与 `submission_from_best` 一样 fail-closed，记入 `stale_predictions`。
  实际预测文件存在才检查；孤立 sidecar 不冒充陈旧产物。
- `blend.json(ok=true)` 且 `blend_test_pred.npy` 存在时，当前来源是融合预测；
  只有选中的预测形成 blocker，未选中的历史指纹只记录不挡 `stage`。

## 错误与边界

单个 JSON 损坏 → 记 `read_errors`，该项为 null，仍然 `ok:true` 且
其它字段照常。诊断工具因为一个坏文件整体崩掉，比少一个字段更没用。

## 测试

- `engine/tests/test_insights.py`：真调 `insights.build(slug)`，
  `mock.patch.object(kapi, "WORK_DIR", tmp)`，覆盖上表每个 stage、
  sha/指纹不一致、损坏 JSON、零联网调用（patch `kapi.run` 断言 0 次）、
  只读（调用前后目录字节快照相同）、`cmd_insights` 输出可 `json.loads`。
- `tests/insights-tool.test.ts`：mock `runEngine` 真调
  `kaggle_insights.execute`，断言 argv 恰为 `['insights','titanic']`、
  结果透传、非法 slug 在 spawn 前被拦。
- 忠实变异：分别撤回 stage 判定、sha 检查、联网守卫接线，红测必须变红。

## 文档同步锁

README 工具数 26→27、引擎回归 90→91、CLI 子命令 22→23、
模块清单加 `insights.py`；vitest 350→353；STATUS/ARCH 相应数字；
AUDIT-FIXES 追加 R62；CHANGELOG 记录新能力。
`tests/readme-claims.test.ts` 与 `engine/tests/test_readme_sync.py`
会严格核对其中工具数、引擎项数与模块清单。
