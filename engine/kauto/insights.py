"""离线进展洞察：只读 work/<slug>/ 的本地产物，回答「现在到哪一步、下一步调什么」。

## 边界

- 不联网：不调 kapi.run / skillbridge，不需要 Kaggle 凭据，也不消耗提交配额。
- 不写盘：所有结论都从已落盘文件读出来；调用前后目录的字节快照必须相同。
- 诊断优先：单个 JSON 坏了只记 read_errors，不让整次洞察崩掉；坏掉的那项
  投影成 null，其它字段照常返回。

## 为什么需要它

`kaggle_status` 看的是远程提交列表（需联网），`kaggle_receipt` 只看最近一次
收据，`kaggle_help` 是静态说明。跑到一半的用户真正要问的是「我本地的产物
齐不齐、指纹/sha 对不对、接着该调哪个工具」。这些事实全在 work/<slug>/，
不需要再问 Kaggle 一次。
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from . import kapi


def _read_json(path: Path) -> tuple[dict | None, str | None]:
    """读一个可选 JSON；缺文件返回 (None, None)，坏文件返回 (None, 原因)。"""
    if not path.exists():
        return None, None
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        return None, f"{path.name}: {type(exc).__name__}: {str(exc)[:160]}"
    if not isinstance(obj, dict):
        return None, f"{path.name}: JSON 顶层不是对象"
    return obj, None


def _project(obj: dict | None, keys: tuple[str, ...]) -> dict | None:
    """只挑调用方需要的键，不把整份运行产物塞进模型上下文。"""
    if obj is None:
        return None
    return {k: obj.get(k) for k in keys}


def _action(tool: str, slug: str, why: str, **extra) -> dict:
    """下一步建议：工具名 + 可直接照抄的参数 + 一句人能判断的理由。"""
    return {"tool": tool, "args": {"slug": slug, **extra}, "why": why}


def build(slug: str) -> dict:
    """把一场比赛的本地进展压成一份结构化诊断。"""
    work = kapi.work_dir(slug)  # safe_slug 在这里完成，绝不自己拼 WORK_DIR。
    read_errors: list[str] = []

    def load(name: str) -> dict | None:
        obj, err = _read_json(work / name)
        if err:
            read_errors.append(err)
        return obj

    meta_path = work / "meta.json"
    prepared = meta_path.exists()
    meta = load("meta.json")
    baseline_raw = load("baseline.json")
    iteration_raw = load("iterate.json")
    blend_raw = load("blend.json")
    provenance_raw = load("submission_provenance.json")
    receipt_raw = load("submission_receipt.json")

    submittable = None if meta is None else bool(meta.get("submittable", True))
    notebook_only = bool((meta or {}).get("notebook_only", False))
    baseline = _project(baseline_raw, (
        "metric", "cv_mean", "valid_score", "higher_is_better",
        "features_fingerprint", "folds",
    ))
    iteration = _project(iteration_raw, (
        "final_cv", "baseline_cv", "delta", "better_than_baseline",
        "nodes_total", "good_nodes", "buggy_nodes", "converged",
    ))
    blend = _project(blend_raw, (
        "ok", "gain_vs_best_single", "pred_kind",
    ))
    receipt = _project(receipt_raw, ("status", "public_score", "reason"))

    # ── submission.csv 与 provenance 的一致性 ──────────────────────────
    sub_path = work / "submission.csv"
    sub_exists = sub_path.exists()
    sub_bytes = sub_path.stat().st_size if sub_exists else 0
    digest = None
    if sub_exists:
        try:
            digest = hashlib.sha256(sub_path.read_bytes()).hexdigest()[:16]
        except OSError as exc:
            read_errors.append(f"submission.csv: {type(exc).__name__}: {exc}")
    prov_sha = (provenance_raw or {}).get("submission_sha256_16")
    provenance_matches = None
    if digest is not None and isinstance(prov_sha, str) and prov_sha:
        provenance_matches = digest == prov_sha
    submission = {
        "exists": sub_exists,
        "bytes": sub_bytes,
        "sha256_16": digest,
        "provenance_source": (provenance_raw or {}).get("source"),
        "provenance_node_id": (provenance_raw or {}).get("node_id"),
        "provenance_matches": provenance_matches,
    }

    blockers: list[str] = []
    if provenance_matches is False:
        blockers.append(
            "submission.csv 的 sha256_16 与 submission_provenance.json 不一致；重跑 write-sub 再提交")

    # ── 预测 sidecar 与当前特征集的一致性 ──────────────────────────────
    # 镜像 submission_from_best 的来源优先级与 fail-closed 语义：
    # blend.json(ok=true) + blend_test_pred.npy 存在时，只有融合预测会被复用；
    # 其它预测文件里的旧指纹是历史信息，不该挡住当前提交。缺 sidecar / 指纹为
    # null / sidecar 损坏时都无法证明「这份预测是当前特征集算的」，判为陈旧。
    current_fp = (baseline_raw or {}).get("features_fingerprint")
    blend_pred = work / "blend_test_pred.npy"
    blend_ok = bool((blend_raw or {}).get("ok")) and blend_pred.exists()
    selected_pred = "blend_test_pred.npy" if blend_ok else "best_test_pred.npy"
    submission["selected_prediction_source"] = selected_pred
    stale_predictions: list[str] = []
    selected_stale = False
    if isinstance(current_fp, str) and current_fp:
        for pred_name in ("best_test_pred.npy", "blend_test_pred.npy"):
            if not (work / pred_name).exists():
                continue   # 没有预测文件，孤立 sidecar 不是证据
            sidecar = work / (pred_name + ".meta.json")
            if not sidecar.exists():
                stale = True
                recorded_fp = None
                cause = "缺少特征指纹记录（旧产物）"
            else:
                record, err = _read_json(sidecar)
                if err:
                    read_errors.append(f"{sidecar.name}: {err}")
                    stale, recorded_fp, cause = True, None, "指纹记录损坏"
                else:
                    recorded_fp = (record or {}).get("features_fingerprint")
                    stale = recorded_fp != current_fp
                    cause = "指纹不一致"
            if stale:
                stale_predictions.append(pred_name)
                if pred_name == selected_pred:
                    selected_stale = True
                    blockers.append(
                        f"当前会复用的 {pred_name} {cause}；重跑 write-sub "
                        f"(baseline={current_fp}, recorded={recorded_fp})")
    status = (receipt_raw or {}).get("status")
    if status in {"blocked", "failed", "timeout"}:
        reason = str((receipt_raw or {}).get("reason") or "无原因")[:160]
        blockers.append(f"提交回执状态 {status}：{reason}；刷新 receipt 再决定下一步")

    if prepared and submittable is False:
        if notebook_only:
            blockers.insert(0, "notebook-only 比赛不接受 csv submission；不要调 kaggle_submit")
        else:
            blockers.insert(0, "meta.json 标记 submittable=false；先查规则再决定是否继续")

    # ── stage 严格按优先级判定 ─────────────────────────────────────────
    if not prepared:
        stage = "unprepared"
        next_actions = [
            _action("kaggle_prepare", slug, "还没有 meta.json；先下载数据并切分本地验证集"),
        ]
    elif submittable is False:
        stage = "not_submittable"
        next_actions = [
            _action("kaggle_info", slug, "确认比赛是否 notebook-only 或已关闭提交入口"),
            _action("kaggle_leaderboard", slug, "只能看榜时，用排行榜判断值不值得换工作流"),
        ]
    elif baseline is None:
        stage = "needs_baseline"
        next_actions = [
            _action("kaggle_baseline", slug, "还没有 baseline.json；先拿到 CV 参照分"),
        ]
    elif status == "scored":
        stage = "submitted"
        next_actions = [
            _action("kaggle_leaderboard", slug, "已有出分收据；看名次决定还值不值得继续迭代"),
            _action("kaggle_iterate", slug, "名次还有空间时，在现有基线上继续搜索", rounds=3),
        ]
    elif blockers:
        stage = "needs_attention"
        next_actions = []
        if selected_stale or provenance_matches is False:
            next_actions.append(
                _action("kaggle_write_sub", slug, "本地产物不一致；重建 submission 与溯源记录"))
        if status in {"blocked", "failed", "timeout"}:
            next_actions.append(
                _action("kaggle_receipt", slug, "刷新回执，确认 Kaggle 侧最新状态", refresh=True))
        if not next_actions:
            next_actions.append(_action("kaggle_info", slug, "先确认比赛规则与提交入口"))
    elif not sub_exists:
        stage = "needs_submission"
        next_actions = [
            _action("kaggle_write_sub", slug, "有基线但还没有 submission.csv；生成提交文件"),
            _action("kaggle_validate", slug, "写完后先做形状校验，不消耗提交配额"),
        ]
    else:
        stage = "ready_to_submit"
        next_actions = [
            _action("kaggle_validate", slug, "提交前先校验形状，避免白烧当日配额"),
            _action("kaggle_submit", slug, "用户确认后执行；不带 confirm 只做预检"),
            _action("kaggle_receipt", slug, "提交后读回公共分，闭环到本地台账"),
        ]

    return {
        "ok": True,
        "offline": True,
        "slug": slug,
        "work_dir": str(work),
        "exists": work.exists(),
        "prepared": prepared,
        "submittable": submittable,
        "notebook_only": notebook_only,
        "stage": stage,
        "baseline": baseline,
        "iteration": iteration,
        "blend": blend,
        "submission": submission,
        "receipt": receipt,
        "stale_predictions": stale_predictions,
        "blockers": blockers,
        "read_errors": read_errors,
        "next_actions": next_actions,
    }
