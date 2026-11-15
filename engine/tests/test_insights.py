"""离线进展洞察（kaggle_insights）的行为级测试。

## 为什么是行为级

这个工具的价值全在「读到什么产物 → 得出什么结论 → 建议调哪个工具」。
只查「源码里有没有 insights 这个词」是恒绿断言：R55/R57 已经两次证明
注释或字符串字面量能让这类测试永远通过。所以这里真调 insights.build()、
真写临时产物、真比对返回结构。

## 只读与离线的硬约束

诊断工具一旦联网就不再是「离线可用」，一旦写盘就不再是「只读」。
两条都用行为钉住：patch kapi.run 断言零调用；调用前后对目录做字节快照。
"""
import hashlib
import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from kauto import kapi

try:
    from kauto import insights
except Exception as exc:  # RED: the feature does not exist yet.
    print(f"  FAIL  insights 模块可导入（{type(exc).__name__}: {exc}）")
    print()
    print("=== 汇总 ===")
    print("1 项未通过")
    raise SystemExit(1)

from kauto import cli as kcli

results = []


def mark(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"   {'PASS' if ok else 'FAIL':4s} {name}" + (f"  ({detail})" if detail else ""))


def write(work, name, obj):
    p = work / name
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False) if isinstance(obj, (dict, list)) else str(obj)
    p.write_bytes(text.encode("utf-8"))


def snapshot(work):
    if not work.exists():
        return {}
    return {str(p.relative_to(work)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(work.rglob("*")) if p.is_file()}


def baseline(fp="fp-aaaa"):
    return {"metric": "accuracy", "cv_mean": 0.81, "valid_score": 0.80,
            "higher_is_better": True, "features_fingerprint": fp, "folds": 5}


def ready_files():
    body = "id,target\n1,0.5\n2,0.6\n"
    sha = hashlib.sha256(body.encode()).hexdigest()[:16]
    return {
        "meta.json": {"submittable": True, "notebook_only": False, "slug": "titanic"},
        "baseline.json": baseline(),
        "submission.csv": body,
        "submission_provenance.json": {"source": "best_node", "node_id": "n1",
                                       "submission_sha256_16": sha},
        "best_test_pred.npy": "fake-npy",
        "best_test_pred.npy.meta.json": {"features_fingerprint": "fp-aaaa"},
    }


def build(slug, files):
    tmp = tempfile.TemporaryDirectory()
    work = Path(tmp.name) / slug
    for name, value in files.items():
        write(work, name, value)
    before = snapshot(work)
    with mock.patch.object(kapi, "WORK_DIR", Path(tmp.name)):
        out = insights.build(slug)
    after = snapshot(work)
    tmp.cleanup()
    return out, before == after


def tools_of(out):
    return [a.get("tool") for a in (out.get("next_actions") or [])]


print("=== 1) 空工作目录：合法阶段，不是错误 ===")
out, unchanged = build("fresh", {})
mark("统一 ok:true", out.get("ok") is True)
mark("标记离线", out.get("offline") is True)
mark("work 目录不存在", out.get("exists") is False)
mark("未 prepare", out.get("prepared") is False)
mark("stage=unprepared", out.get("stage") == "unprepared", str(out.get("stage")))
mark("先建议 kaggle_prepare", tools_of(out)[:1] == ["kaggle_prepare"], str(tools_of(out)))

print("\n=== 2) notebook-only：早拦，不劝提交 ===")
files = {"meta.json": {"submittable": False, "notebook_only": True},
         "baseline.json": baseline(), "submission.csv": "id,target\n1,0.5\n"}
out, _ = build("nbo", files)
mark("stage=not_submittable", out.get("stage") == "not_submittable", str(out.get("stage")))
mark("notebook_only 透传", out.get("notebook_only") is True)
mark("blockers 点名 notebook", any("notebook" in str(b).lower() for b in (out.get("blockers") or [])))
mark("不建议 kaggle_submit", "kaggle_submit" not in tools_of(out))

print("\n=== 3) prepared 但无 baseline ===")
out, _ = build("nobase", {"meta.json": {"submittable": True, "notebook_only": False}})
mark("stage=needs_baseline", out.get("stage") == "needs_baseline", str(out.get("stage")))
mark("baseline=null", out.get("baseline") is None)
mark("建议 kaggle_baseline", "kaggle_baseline" in tools_of(out))

print("\n=== 4) 有 baseline 但无 submission ===")
out, _ = build("nosub", {"meta.json": {"submittable": True, "notebook_only": False},
                         "baseline.json": baseline()})
mark("stage=needs_submission", out.get("stage") == "needs_submission", str(out.get("stage")))
mark("建议 kaggle_write_sub", "kaggle_write_sub" in tools_of(out))

print("\n=== 5) 完整就绪 ===")
out, unchanged = build("ready", ready_files())
mark("stage=ready_to_submit", out.get("stage") == "ready_to_submit", str(out.get("stage")))
mark("没有 blockers", (out.get("blockers") or []) == [])
mark("没有陈旧预测", (out.get("stale_predictions") or []) == [])
mark("submission.exists", (out.get("submission") or {}).get("exists") is True)
mark("provenance_matches", (out.get("submission") or {}).get("provenance_matches") is True)
mark("baseline 投影 cv_mean", (out.get("baseline") or {}).get("cv_mean") == 0.81)
mark("baseline 投影指纹", (out.get("baseline") or {}).get("features_fingerprint") == "fp-aaaa")
mark("建议 validate 与 submit", "kaggle_validate" in tools_of(out) and "kaggle_submit" in tools_of(out))
mark("next_actions 结构完整", all(isinstance(a.get("tool"), str) and isinstance(a.get("why"), str)
                                 for a in (out.get("next_actions") or [])))

print("\n=== 6) provenance sha 与文件不符 ===")
files = ready_files()
files["submission_provenance.json"]["submission_sha256_16"] = "deadbeefdeadbeef"
out, _ = build("badsha", files)
mark("provenance_matches=false", (out.get("submission") or {}).get("provenance_matches") is False)
mark("blockers 点名 sha256", any("sha256" in str(b).lower() for b in (out.get("blockers") or [])))
mark("stage=needs_attention", out.get("stage") == "needs_attention", str(out.get("stage")))
mark("建议重跑 write-sub", "kaggle_write_sub" in tools_of(out))

print("\n=== 7) 特征指纹陈旧（含融合 sidecar）===")
files = ready_files()
files["best_test_pred.npy.meta.json"]["features_fingerprint"] = "fp-old"
files["blend_test_pred.npy"] = "fake-blend-npy"
files["blend.json"] = {"ok": True, "gain_vs_best_single": 0.01, "pred_kind": "valid"}
files["blend_test_pred.npy.meta.json"] = {"features_fingerprint": "fp-old"}
out, _ = build("stale", files)
mark("两个陈旧预测都被点名", set(out.get("stale_predictions") or []) ==
     {"best_test_pred.npy", "blend_test_pred.npy"}, str(out.get("stale_predictions")))
mark("stage=needs_attention", out.get("stage") == "needs_attention", str(out.get("stage")))
mark("建议重跑 write-sub", "kaggle_write_sub" in tools_of(out))

print("\n=== 8) 已出分 ===")
files = ready_files()
files["submission_receipt.json"] = {"status": "scored", "public_score": 0.79,
                                    "reason": None}
out, _ = build("scored", files)
mark("stage=submitted", out.get("stage") == "submitted", str(out.get("stage")))
mark("receipt.status 透传", (out.get("receipt") or {}).get("status") == "scored")
mark("建议看排行榜", "kaggle_leaderboard" in tools_of(out))

print("\n=== 9) 提交回执被阻塞 ===")
files = ready_files()
files["submission_receipt.json"] = {"status": "blocked", "public_score": None,
                                    "reason": "规则未接受"}
out, _ = build("blocked", files)
mark("stage=needs_attention", out.get("stage") == "needs_attention", str(out.get("stage")))
mark("建议刷新 receipt", "kaggle_receipt" in tools_of(out))

print("\n=== 10) 融合结果投影 ===")
files = ready_files()
files["blend.json"] = {"ok": True, "gain_vs_best_single": 0.012, "pred_kind": "valid"}
out, _ = build("blended", files)
mark("blend.ok", (out.get("blend") or {}).get("ok") is True)
mark("blend.gain 透传", (out.get("blend") or {}).get("gain_vs_best_single") == 0.012)

print("\n=== 11) 损坏 JSON 不整体崩 ===")
files = ready_files()
files["baseline.json"] = "{not json"
out, _ = build("broken", files)
mark("仍然 ok:true", out.get("ok") is True)
mark("read_errors 非空", bool(out.get("read_errors")))
mark("baseline=null", out.get("baseline") is None)

print("\n=== 12) 零联网 + 只读 ===")
out, unchanged = build("offline", ready_files())
mark("目录字节快照不变（只读）", unchanged)
mark("offline=true", out.get("offline") is True)
tmp = tempfile.TemporaryDirectory()
work = Path(tmp.name) / "net"
for name, value in ready_files().items():
    write(work, name, value)
with mock.patch.object(kapi, "WORK_DIR", Path(tmp.name)), \
     mock.patch.object(kapi, "run", side_effect=AssertionError("联网了")) as net:
    out2 = insights.build("net")
mark("没有调用 kapi.run", net.call_count == 0, f"calls={net.call_count}")
mark("联网守卫下仍 ok:true", out2.get("ok") is True)
tmp.cleanup()

print("\n=== 13) CLI 接线与 JSON 输出 ===")
parser = kcli.build_parser()
parsed = parser.parse_args(["insights", "titanic"])
mark("insights 子命令存在且指向 cmd_insights", getattr(parsed, "fn", None) is kcli.cmd_insights)
tmp = tempfile.TemporaryDirectory()
work = Path(tmp.name) / "cliready"
for name, value in ready_files().items():
    write(work, name, value)
buf = io.StringIO()
with mock.patch.object(kapi, "WORK_DIR", Path(tmp.name)), redirect_stdout(buf):
    rc = kcli.cmd_insights(SimpleNamespace(slug="cliready"))
try:
    payload = json.loads(buf.getvalue())
except Exception as exc:
    payload = {"__parse_error__": str(exc)}
mark("cmd_insights 退出 0", rc == 0, str(rc))
mark("stdout 是合法 JSON 且带 stage", isinstance(payload, dict) and
     payload.get("stage") == "ready_to_submit", str(payload)[:160])
tmp.cleanup()

print("\n=== 14) 无法证明预测是当前的，就必须 fail-closed ===")
cases = [
    ("缺 sidecar", lambda f: f.pop("best_test_pred.npy.meta.json")),
    ("sidecar 指纹为 null", lambda f: f["best_test_pred.npy.meta.json"].__setitem__("features_fingerprint", None)),
    ("sidecar 损坏", lambda f: f.__setitem__("best_test_pred.npy.meta.json", "{bad json")),
]
for idx, (label, mutate) in enumerate(cases):
    files = ready_files()
    mutate(files)
    out, _ = build("uncertain-" + str(idx), files)
    mark(label + " 被列入 stale_predictions", "best_test_pred.npy" in (out.get("stale_predictions") or []),
         str(out.get("stale_predictions")))
    mark(label + " stage=needs_attention", out.get("stage") == "needs_attention", str(out.get("stage")))
    mark(label + " 建议重跑 write-sub", "kaggle_write_sub" in tools_of(out), str(tools_of(out)))

print("\n=== 15) 孤立的 sidecar 不该冒充预测文件 ===")
files = ready_files()
files.pop("best_test_pred.npy")
files["best_test_pred.npy.meta.json"]["features_fingerprint"] = "fp-old"
out, _ = build("orphan-sidecar", files)
mark("孤立 sidecar 不列入 stale_predictions", (out.get("stale_predictions") or []) == [],
     str(out.get("stale_predictions")))
mark("孤立 sidecar 不挡住 ready_to_submit", out.get("stage") == "ready_to_submit", str(out.get("stage")))

print("\n=== 16) 只有当前会选中的预测来源应该形成 blocker ===")
files = ready_files()
files["best_test_pred.npy.meta.json"]["features_fingerprint"] = "fp-old"
files["blend_test_pred.npy"] = "fake-blend-npy"
files["blend.json"] = {"ok": True, "gain_vs_best_single": 0.01, "pred_kind": "valid"}
files["blend_test_pred.npy.meta.json"] = {"features_fingerprint": "fp-aaaa"}
out, _ = build("blend-selected", files)
mark("仍记录未选中的 best 预测陈旧", (out.get("stale_predictions") or []) == ["best_test_pred.npy"],
     str(out.get("stale_predictions")))
mark("selected_prediction_source 指向 blend",
     (out.get("submission") or {}).get("selected_prediction_source") == "blend_test_pred.npy",
     str((out.get("submission") or {}).get("selected_prediction_source")))
mark("未选中的 best 陈旧不挡 stage", out.get("stage") == "ready_to_submit", str(out.get("stage")))
mark("不建议无谓重建 submission", "kaggle_write_sub" not in tools_of(out), str(tools_of(out)))

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
