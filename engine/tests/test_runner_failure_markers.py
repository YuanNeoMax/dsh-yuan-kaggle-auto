"""回归运行器自身的失败判据（R64）。

run_all_tests.py 把每个脚本的输出整段拿去扫关键字。R63 的洞察测试
输出里有一行标题「就必须 fail-closed」，退出码 0、16 组断言全过，
却被大小写不敏感的整段词匹配判成 FAIL。这里用行为级断言钉住：
普通文案不是失败，显式失败标记仍然要抓，退出码语义不被削弱。
"""
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import run_all_tests as runner

results = []


def mark(name, ok, detail=""):
    results.append((name, bool(ok)))
    print("  " + ("PASS" if ok else "未通过") + "  " + name + ("  (" + detail + ")" if detail else ""))


def hits(text):
    fn = getattr(runner, "failure_hits", None)
    if fn is None:
        return None
    return fn(text)


print("=== 1) 退出码 0 的真实洞察脚本不该被判失败 ===")
r = runner.run_one("test_insights.py")
mark("test_insights.py 被判 OK", r["status"] == "OK", str(r["status"]) + " hits=" + str(r.get("hits")))

print("=== 2) 普通文案里的小写 fail 不是失败标记 ===")
case_a = "=== 14) 无法证明预测是当前的，就必须 fail-closed ==="
mark("fail-closed 标题不命中", hits(case_a) == [], str(hits(case_a)))
case_b = "this will fail-closed gracefully"
mark("全小写 fail 单词不命中", hits(case_b) == [], str(hits(case_b)))
case_c = "UNEXPECTED_EOF_WHILE_READING"
mark("标识符 UNEXPECTED_EOF 不命中", hits(case_c) == [], str(hits(case_c)))

print("=== 3) 显式失败标记仍然要抓 ===")
mark("缩进 FAIL 行命中", "FAIL" in (hits("  FAIL 缺 sidecar") or []), str(hits("  FAIL 缺 sidecar")))
mark("结论里的 FAIL 命中", "FAIL" in (hits("结论: FAIL 前导零被丢弃") or []), str(hits("结论: FAIL 前导零被丢弃")))
mark("MISMATCH 行命中", "MISMATCH" in (hits("  MISMATCH got=1") or []), str(hits("  MISMATCH got=1")))
mark("AssertionError 命中", "AssertionError" in (hits("AssertionError: 联网了") or []), str(hits("AssertionError: 联网了")))
mark("纯 PASS 输出不命中", hits("  PASS foo / 全部通过") == [], str(hits("  PASS foo / 全部通过")))

print("=== 4) 退出码语义不被文本兜底削弱 ===")
with mock.patch.object(runner.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout="  FAIL 探针结果不对", stderr="")):
    r0 = runner.run_one("test_suite_audit.py")
mark("退出码 0 但显式 FAIL 仍判 FAIL", r0["status"] == "FAIL", str(r0["status"]))
with mock.patch.object(runner.subprocess, "run", return_value=SimpleNamespace(returncode=3, stdout="", stderr="")):
    r3 = runner.run_one("test_suite_audit.py")
mark("非零退出码判 FAIL", r3["status"] == "FAIL", str(r3["status"]))
with mock.patch.object(runner.subprocess, "run", return_value=SimpleNamespace(returncode=runner.SKIP_CODE, stdout="SKIP precondition", stderr="")):
    r77 = runner.run_one("test_suite_audit.py")
mark("退出码 77 判 SKIP", r77["status"] == "SKIP", str(r77["status"]))

print("=== 5) PASS 结果行里引用标记只是诊断文案 ===")
mark("PASS 行里的 FAIL 文案不命中", hits("  PASS  缩进 FAIL 行命中  (['FAIL'])") == [], str(hits("  PASS  缩进 FAIL 行命中  (['FAIL'])")))
mark("PASS 行里的 MISMATCH 文案不命中", hits("  PASS  MISMATCH 行命中  (['MISMATCH'])") == [], str(hits("  PASS  MISMATCH 行命中  (['MISMATCH'])")))
mark("PASS 行里的 AssertionError 文案不命中", hits("  PASS  AssertionError 命中  (['AssertionError'])") == [], str(hits("  PASS  AssertionError 命中  (['AssertionError'])")))

print("=== 汇总 ===")
bad = [n for n, ok in results if not ok]
print("全部通过" if not bad else str(len(bad)) + " 项未通过：" + ", ".join(bad))
raise SystemExit(1 if bad else 0)
