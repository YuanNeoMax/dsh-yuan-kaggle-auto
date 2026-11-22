"""test_observe.py — LLM 会话旁路落盘的契约（自研 runner 风格，无 pytest）。

观测对象是 Kaggle CLI 引擎的 LLM 会话，不是 DSH 自身会话。
不侵入业务路径：record_llm 失败必须被吞掉，绝不打断迭代。
"""
import ast
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from kauto import observe


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


# --- 1. 环境变量开关 ---
_saved = os.environ.get("KAUTO_OBSERVE")
try:
    for _v in ("0", "false", "off", "no"):
        os.environ["KAUTO_OBSERVE"] = _v
        check(observe.enabled() is False, "KAUTO_OBSERVE=" + _v + " 应关闭")
    os.environ["KAUTO_OBSERVE"] = "1"
    check(observe.enabled() is True, "KAUTO_OBSERVE=1 应开启")
    os.environ.pop("KAUTO_OBSERVE", None)
    check(observe.enabled() is True, "缺省应开启")
finally:
    if _saved is None:
        os.environ.pop("KAUTO_OBSERVE", None)
    else:
        os.environ["KAUTO_OBSERVE"] = _saved
print("PASS enabled/env")

with tempfile.TemporaryDirectory() as _td:
    root = Path(_td)

    # --- 2. 追加 JSONL 且绝不写 key ---
    observe.record_llm(
        root, slug="demo", stage="improve", model="hy4-flash-free",
        effort="high", prompt="给我一版特征", response="def build_features...",
        seconds=12.5, diag="data行=3", ok=True, node="abc123",
        key="super-secret-must-never-land-on-disk",
    )
    path = observe.session_path(root)
    check(path.exists(), "session_path 应存在")
    rows = [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]
    check(len(rows) == 1, "应恰好一条")
    row = rows[0]
    check(row["slug"] == "demo" and row["stage"] == "improve", "slug/stage 不符")
    check(row["response"].startswith("def build_features"), "response 不符")
    check(row["node"] == "abc123" and row["ok"] is True, "node/ok 不符")
    check(row["ts"] > 0, "ts 应为正整数")
    check("key" not in row and "super-secret" not in json.dumps(row), "密钥绝不能落盘")
print("PASS record_llm/redaction")

with tempfile.TemporaryDirectory() as _td2:
    root2 = Path(_td2)
    # --- 3. 追加 + MAX_TEXT 截断 ---
    observe.record_llm(root2, slug="demo", stage="draft", model="m", prompt="1", response="a", seconds=1)
    observe.record_llm(root2, slug="demo", stage="debug", model="m", prompt="2" * 50000, response="b", seconds=2)
    ev = observe.read_events(root2)
    check([e["line"] for e in ev] == [1, 2], "行号应递增")
    check(ev[1]["stage"] == "debug", "第二条 stage 不符")
    check(len(ev[1]["prompt"]) <= observe.MAX_TEXT, "prompt 应被截断")
print("PASS append/bounded")

with tempfile.TemporaryDirectory() as _td3:
    root3 = Path(_td3)
    # --- 4. since_line 增量 + 坏行跳过 ---
    p3 = observe.session_path(root3)
    p3.write_text(
        json.dumps({"line": 1, "slug": "demo"}) + "\n"
        + "{broken json\n"
        + json.dumps({"line": 3, "slug": "demo", "stage": "improve"}) + "\n",
        encoding="utf-8",
    )
    check([e["line"] for e in observe.read_events(root3)] == [1, 3], "坏行应跳过")
    check([e["line"] for e in observe.read_events(root3, since_line=1)] == [3], "since_line 应生效")
print("PASS read_events/incremental")

# --- 5. 旁路失败静默降级 ---
with tempfile.TemporaryDirectory() as _td4:
    blocker = Path(_td4) / observe.SESSION_FILE
    blocker.write_text("not a directory", encoding="utf-8")
    observe.record_llm(Path(_td4) / "impossible", slug="demo", stage="draft",
                       model="m", prompt="p", response="r", seconds=1)
print("PASS record_never_raises")

# --- 6. AST 静态断言接线 ---
_llm_src = (ROOT / "kauto" / "llmio.py").read_text(encoding="utf-8")
_tree = ast.parse(_llm_src)
_fn = next(n for n in ast.walk(_tree) if isinstance(n, ast.FunctionDef) and n.name == "llm_call")
_calls = [ast.unparse(n.func) for n in ast.walk(_fn) if isinstance(n, ast.Call)]
check(any("record_llm" in c for c in _calls),
      "llm_call 必须调用旁路 record_llm：" + str(_calls))
print("PASS llm_call/wired")

_iter_src = (ROOT / "kauto" / "iter.py").read_text(encoding="utf-8")
_itree = ast.parse(_iter_src)
_lcalls = [n for n in ast.walk(_itree)
           if isinstance(n, ast.Call) and getattr(n.func, "id", None) == "llm_call"]
check(bool(_lcalls), "iter.py 应存在 llm_call 调用")
check(any(any(kw.arg == "observe" for kw in c.keywords) for c in _lcalls),
      "iter.py 的 llm_call 必须传 observe 关键字")
print("PASS iter/wired")

print("全部通过 test_observe")
