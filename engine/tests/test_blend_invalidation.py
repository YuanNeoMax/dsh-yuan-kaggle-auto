"""R55：restore / iterate 换掉 best_* 后，旧融合必须失效。

实测缺陷：跑过一次成功 blend 后 blend.json(ok=true) + blend_test_pred.npy
留在 work 里；随后 restore 到另一个节点，再 write-sub 仍按 blend.json
选中旧融合预测 —— 用户以为回退到了单模 B，交出去的却是旧融合。
更糟的是 provenance 只读 best_node.txt，把 node_id 记成 B，
_pre_submit_gate 的 best_node 一致性检查因此放行，全链路无异常。
"""
import json
import shutil
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np

from kauto import archive as arc, iter as kiter, storage
from _layout_guard import probe

SRC = probe("work/demo-comp")
if not SRC.is_dir():
    print("SKIP  work/demo-comp 不存在")
    raise SystemExit(77)

results = []

with tempfile.TemporaryDirectory() as d:
    work = Path(d) / "demo-comp"
    shutil.copytree(SRC, work)

    meta = json.loads((work / "meta.json").read_text(encoding="utf-8"))
    meta["work_dir"] = str(work)

    # 造「上一次成功融合」：varied 假预测 + 对齐的特征指纹 + ok=true
    fp = json.loads((work / "baseline.json").read_text(encoding="utf-8")).get(
        "features_fingerprint")
    best_pred = np.asarray(storage.load_npy(work / "best_test_pred.npy"))
    fake = np.roll(best_pred, max(1, len(best_pred) // 3))
    if fake.dtype.kind == "f":
        fake = np.clip(fake * 0.37 + 0.11 + np.arange(len(fake)) * 1e-6,
                       1e-6, 1 - 1e-6)
    storage.save_npy(work / "blend_test_pred.npy", fake, expect_varied=False)
    storage.write_json(work / "blend_test_pred.npy.meta.json",
                       {"features_fingerprint": fp, "written_at": 0})
    storage.write_json(work / "blend.json",
                       {"ok": True, "pred_kind": "valid",
                        "blend_score_on_valid": 0.1, "weights": {"oldA": 1.0}})

    old_best = (work / "best_node.txt").read_text(encoding="utf-8").strip()
    rows = arc.list_archived(work)
    other = next((r["node_id"] for r in rows
                  if r.get("node_id") != old_best
                  and all((work / "archive" / r["node_id"] / n).exists()
                          for n in ("candidate.py", "valid_pred.npy",
                                    "test_pred.npy"))), None)
    if not other:
        print("SKIP  夹具里没有第二个完整归档节点")
        raise SystemExit(77)

    print("旧 best_node=" + str(old_best) + "  回退目标=" + str(other))
    rr = arc.restore_node(work, other)
    print("restore: " + str(rr.get("ok")) +
          " | blend.json 仍在: " + str((work / "blend.json").exists()))

    with mock.patch.object(kiter.prep, "load_work", lambda slug: dict(meta)):
        r = kiter.submission_from_best("demo-comp")
    prov = r.get("provenance") or {}
    print("prediction_source = " + str(r.get("prediction_source")) +
          " | provenance.node_id = " + str(prov.get("node_id")))

    results.append(("restore 后旧融合决策文件被清除",
                    not (work / "blend.json").exists()))
    results.append(("write-sub 回退到单模而非旧融合",
                    r.get("prediction_source") == "best_node"))
    results.append(("溯源 node_id 与回退目标一致",
                    prov.get("node_id") == other))



# ── 补齐另外两条写入方与 sidecar 口径 ─────────────────────────────────────
# 上面只测了 restore。iterate 的 improved 分支同样会换 best_*，
# 而 prep 的切分变更清旧列表也必须与 invalidate_blend 删同一组文件。
import ast
import inspect
import textwrap

src_iter = textwrap.dedent(inspect.getsource(kiter.iterate))
tree = ast.parse(src_iter)
improved_calls_invalidate = False
for node in ast.walk(tree):
    if not isinstance(node, ast.If):
        continue
    cond = ast.get_source_segment(src_iter, node.test) or ""
    if "improved" not in cond:
        continue
    # 查真实的调用节点，而不是"分支文本里出现过这个单词"——
    # 注释或字符串字面量都能让后者恒绿（本项目踩过三次）。
    for stmt in node.body:
        improved_calls_invalidate = any(
            isinstance(s, ast.Call)
            and isinstance(s.func, ast.Attribute)
            and s.func.attr == "invalidate_blend"
            for s in ast.walk(stmt))
        if improved_calls_invalidate:
            break
    if improved_calls_invalidate:
        break
print("iterate improved 分支让旧融合失效:", improved_calls_invalidate)
results.append(("iterate 换最优时也清旧融合", improved_calls_invalidate))

with tempfile.TemporaryDirectory() as d2:
    w2 = Path(d2)
    trio = ("blend.json", "blend_test_pred.npy",
            "blend_test_pred.npy.meta.json")
    for n in trio:
        (w2 / n).write_text("stale", encoding="utf-8")
    removed = arc.invalidate_blend(w2)
    gone = all(not (w2 / n).exists() for n in trio)
    print("invalidate_blend 删除:", removed)
    results.append(("invalidate_blend 删除决策/预测/sidecar 三件",
                    len(removed) == 3 and gone))

prep_src = (Path(__file__).resolve().parent.parent / "kauto" /
            "prep.py").read_text(encoding="utf-8")
prep_tree = ast.parse(prep_src)
derived = set()
for node in ast.walk(prep_tree):
    if (isinstance(node, ast.Assign) and isinstance(node.value, ast.List)
            and any(isinstance(x, ast.Name) and x.id == "derived"
                    for x in node.targets)):
        derived = {e.value for e in node.value.elts
                   if isinstance(e, ast.Constant) and isinstance(e.value, str)}
prep_clears_all = {"blend.json", "blend_test_pred.npy",
                   "blend_test_pred.npy.meta.json"}.issubset(derived)
print("切分变更清旧列表含 blend 三件:", prep_clears_all)
results.append(("切分变更时 blend 三件一起失效", prep_clears_all))

print("\n=== 汇总 ===")
bad = 0
for n, ok in results:
    print("  " + ("PASS" if ok else "FAIL") + "  " + n)
    bad += 0 if ok else 1
print()
print("全部通过" if bad == 0 else str(bad) + " 项未通过")
raise SystemExit(1 if bad else 0)