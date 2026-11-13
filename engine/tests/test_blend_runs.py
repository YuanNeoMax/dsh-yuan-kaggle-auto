"""blend 的贪心与权重扫描必须真的能跑起来。

实测缺陷：blend.py:328/351/365 三处 `score(metric, _ylab, ...)` 里的 `_ylab`
全文件**没有任何赋值**（grep 只有这三处使用），一旦有 >=2 个候选走到贪心，
直接 NameError: name '_ylab' is not defined。而 blend 只有在候选不足 2 个
或全部被相关性过滤剔除时才会提前返回，所以它"平时看不见"，真跑就炸。

这个脚本用 mock 把 load_work / collect_candidates 换成内存夹具，
专门走贪心 + 权重扫描这条路径。
"""
import json
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np
import pandas as pd

from kauto import blend as blend_mod

rng = np.random.default_rng(7)

with tempfile.TemporaryDirectory() as d:
    work = Path(d)
    y = rng.normal(size=120)
    pd.DataFrame({"y": y}).to_csv(work / "train.csv", index=False)
    pd.DataFrame({"y": y[:60]}).to_csv(work / "valid.csv", index=False)
    (work / "baseline.json").write_text(json.dumps({"metric": "rmse"}), encoding="utf-8")

    # 两个候选：pred_a 噪声小（更优），pred_b 噪声大且与 a 相关性 < 0.9
    pred_a = y + rng.normal(scale=0.05, size=len(y))
    pred_b = y + rng.normal(scale=0.60, size=len(y))
    corr = float(np.corrcoef(pred_a, pred_b)[0, 1])
    cands = [
        {"id": "a", "kind": "oof", "pred": pred_a, "test": pred_a[:40], "cv": None},
        {"id": "b", "kind": "oof", "pred": pred_b, "test": pred_b[:40], "cv": None},
    ]
    meta = {"work_dir": str(work), "target": "y", "task": "regression",
            "kind": "single", "n_classes": 0}

    with mock.patch.object(blend_mod.prep, "load_work", lambda slug: meta), \
            mock.patch.object(blend_mod, "collect_candidates",
                             lambda slug, min_score=None: [dict(c) for c in cands]):
        try:
            out = blend_mod.blend("unit", max_iter=10, top_k=6)
        except NameError as exc:
            print("FAIL: blend 在贪心阶段抛 NameError:", exc)
            raise SystemExit(1)

print("候选相关性:", round(corr, 3))
print("ok:", out.get("ok"), "| method:", out.get("method"),
      "| gain:", out.get("gain_vs_best_single"))
print("weights:", out.get("weights"))

problems = []
if "ok" not in out:
    problems.append("返回值里没有 ok")
if out.get("ok"):
    if not (work / "blend_test_pred.npy").exists():
        problems.append("ok=true 却没有写 blend_test_pred.npy")
    w = out.get("weights") or {}
    if not w:
        problems.append("ok=true 但没有权重")
    if abs(sum(w.values()) - 1.0) > 1e-6:
        problems.append("权重之和应为 1，实际 " + str(sum(w.values())))
    if "blend_score_on_oof" not in out:
        problems.append("oof 口径的分数键名应为 blend_score_on_oof")
else:
    if not out.get("reason"):
        problems.append("ok=false 时必须有 reason")

if problems:
    for p in problems:
        print("FAIL:", p)
    raise SystemExit(1)

print("OK: 贪心/权重扫描路径可运行，权重归一")
# ── 分类路径：标签要先编码成 0..K-1，指标吃概率 ───────────────────────────
with tempfile.TemporaryDirectory() as d2:
    work2 = Path(d2)
    y2 = np.array([0, 1] * 60)
    pd.DataFrame({"y": y2}).to_csv(work2 / "train.csv", index=False)
    pd.DataFrame({"y": y2[:60]}).to_csv(work2 / "valid.csv", index=False)
    (work2 / "baseline.json").write_text(json.dumps({"metric": "auc"}), encoding="utf-8")
    # 概率形状的预测：a 更贴合标签，b 接近瞎猜
    pa = np.clip(y2 * 0.8 + rng.normal(scale=0.1, size=len(y2)), 0.01, 0.99)
    pb = np.clip(y2 * 0.35 + rng.normal(scale=0.35, size=len(y2)), 0.01, 0.99)
    cands2 = [
        {"id": "ca", "kind": "oof", "pred": pa, "test": pa[:40], "cv": None},
        {"id": "cb", "kind": "oof", "pred": pb, "test": pb[:40], "cv": None},
    ]
    meta2 = {"work_dir": str(work2), "target": "y", "task": "classification",
             "kind": "binary", "n_classes": 2}
    with mock.patch.object(blend_mod.prep, "load_work", lambda slug: meta2), \
            mock.patch.object(blend_mod, "collect_candidates",
                             lambda slug, min_score=None: [dict(c) for c in cands2]):
        try:
            out2 = blend_mod.blend("unit2", max_iter=8, top_k=6)
        except Exception as exc:
            print("FAIL: 分类路径异常:", type(exc).__name__, exc)
            raise SystemExit(1)

print("分类 ok:", out2.get("ok"), "| score:",
      out2.get("blend_score_on_oof"), "| best_single:", out2.get("best_single"))
if "ok" not in out2:
    print("FAIL: 分类路径返回值里没有 ok")
    raise SystemExit(1)
print("OK: 分类路径同样可运行（标签被编码、指标吃概率）")
