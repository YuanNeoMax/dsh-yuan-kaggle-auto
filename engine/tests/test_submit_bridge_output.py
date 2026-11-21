"""提交桥接不能把 stdout/stderr 二选一丢掉。

vendor 的 competition_submit.py 把成功/计划/台账写 stdout，把 blocker、缺凭据、
traceback 写 stderr；调用方根据 exit 判断成败，并直接打印 output 解释原因。
""".strip()
import inspect
import sys
import tempfile
from contextlib import ExitStack
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import kapi, skillbridge

results = []

def mark(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"  {'PASS' if ok else 'FAIL':4s} {name}" + (f"  ({detail})" if detail else ""))

def submit_with(out, err, rc, confirm=True, direct_error="direct: proxy down"):
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        root = Path(tmp)
        (root / "competition_submit.py").write_text("# probe", encoding="utf-8")
        sub = root / "submission.csv"
        sub.write_bytes(b"id,target\n1,0.5\n2,0.6\n")
        stack.enter_context(mock.patch.object(skillbridge, "COMP_SCRIPTS", root))
        stack.enter_context(mock.patch.object(skillbridge, "_run", return_value=(out, err, rc)))
        stack.enter_context(mock.patch.object(kapi, "direct_submit",
                                              return_value={"ok": False, "error": direct_error}))
        return skillbridge.submit(sub, "probe", "message", confirm=confirm)

print("=== 1) 确认提交时两路输出都保留 ===")
r = submit_with("Confirmed with --yes: submit to a competition\nSubmitted as submission 42.",
                "error: submissions to this competition are closed", 2)
mark("stdout 计划/成功文案保留", "Confirmed with --yes" in r["output"] and "submission 42" in r["output"])
mark("stderr blocker 保留", "submissions to this competition are closed" in r["output"], r["output"][-90:])
mark("直连失败原因保留", "direct: proxy down" in r["output"])
mark("退出码沿用 vendor 结果", r["exit"] == 2, str(r["exit"]))
mark("confirmed/via 不被输出修复改变", r["confirmed"] is True and r["via"] == "skill_script")

print("\n=== 2) stdout 已经成功时，stderr 的故障也不能消失 ===")
r2 = submit_with("Submitted as submission 43. Recorded in ledger.",
                 "Traceback (most recent call last):\n  ledger write failed", 0)
mark("stdout 成功文案保留", "submission 43" in r2["output"])
mark("stderr traceback 保留", "ledger write failed" in r2["output"], r2["output"][-90:])
mark("不改变 exit=0 的提交判定", r2["exit"] == 0)

print("\n=== 3) dry-run 与仅有一路输出的既有契约 ===")
r3 = submit_with("Dry run. Nothing was sent to Kaggle.", "warning: no submissions left today", 0, confirm=False)
mark("dry-run stdout 保留", "Dry run" in r3["output"])
mark("warning stderr 保留", "no submissions left today" in r3["output"])
mark("未确认状态保留", r3["confirmed"] is False)
r4 = submit_with("", "error: no Kaggle credential was found", 2, confirm=False)
mark("只有 stderr 的失败原因保留", "no Kaggle credential" in r4["output"])
r5 = submit_with("Submitted as submission 44.", "", 0, confirm=False)
mark("只有 stdout 的成功输出保留", "submission 44" in r5["output"])

print("\n=== 4) 提交桥接实现不再二选一 ===")
src = inspect.getsource(skillbridge.submit)
mark("submit 不再使用 (out or err) 二选一", "text = (out or err).strip()" not in src)

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
