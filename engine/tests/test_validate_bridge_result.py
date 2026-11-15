"""skillbridge.validate 的通过判据必须与 vendor 脚本的退出码一一对齐。"""
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import skillbridge

results = []

def mark(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"  {'PASS' if ok else 'FAIL':4s} {name}" + (f"  ({detail})" if detail else ""))

def validate_with(out, err, rc):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "competition_validate.py").write_text("# probe", encoding="utf-8")
        with mock.patch.object(skillbridge, "COMP_SCRIPTS", root), \
             mock.patch.object(skillbridge, "_run", return_value=(out, err, rc)):
            return skillbridge.validate(root / "submission.csv", None, "probe")

print("=== 1) 非零退出码一律不通过 ===")
v = validate_with("", "error: no sample submission to compare with: denied.", 4)
mark("缺 sample 返回 passed=false", v["passed"] is False, str(v["exit"]))
v2 = validate_with("1 of 5 checks failed. Fix the file before submitting.", "", 1)
mark("检查失败返回 passed=false", v2["passed"] is False, str(v2["exit"]))

print("\n=== 2) 退出码 0 时按 vendor 文案判据放行 ===")
v3 = validate_with("No check failed, with 1 warning(s) to look at before submitting.", "", 0)
mark("带 warning 的通过文案放行", v3["passed"] is True)
v4 = validate_with("Every check passed. The shape is right; this does not score the predictions.", "", 0)
mark("全通过文案放行", v4["passed"] is True)
v5 = validate_with("No check failed.\nEvery check passed.", "ignored when stdout exists", 0)
mark("stdout 存在时仍按 stdout 判", v5["passed"] is True)

print("\n=== 3) 不能把失败理由藏起来 ===")
v6 = validate_with("Progress: checking rows\nOK columns", "FATAL: sample download denied\nHTTP 403", 4)
mark("stdout 与 stderr 同时出现时保留 stderr", "sample download denied" in v6["output"], v6["output"][-80:])
mark("stdout 与 stderr 同时出现时保留 stdout", "Progress: checking rows" in v6["output"])
mark("非零退出码仍不通过", v6["passed"] is False)
v8 = validate_with("Every check passed. The shape is right.", "FATAL: upstream validation failed", 0)
mark("stdout 成功但 stderr 报致命错误时不放行", v8["passed"] is False, str(v8["passed"]))
mark("stderr 的致命原因出现在 output", "FATAL" in v8["output"], v8["output"][-80:])
v9 = validate_with("Progress: checking rows", "Every check passed. The shape is right.", 0)
mark("成功文案只在 stderr 且 stdout 有正文时不放行", v9["passed"] is False, str(v9["passed"]))
v10 = validate_with("Every check passed. The shape is right.", "WARNING: empty predictions allowed", 0)
mark("普通 warning 不挡住 exit=0 的成功", v10["passed"] is True)

print("\n=== 4) 仅文案命中但退出码异常时不得放行 ===")
v7 = validate_with("Every check passed.", "", 1)
mark("exit=1 即使文案说通过也不放行", v7["passed"] is False)

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
