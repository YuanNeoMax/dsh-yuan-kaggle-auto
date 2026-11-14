"""R56：llm_call 把 model 当成 base URL；prefer=external 直接崩。

## 缺陷 A（逐字探测输出）

设 KAUTO_LLM_BASE=http://127.0.0.1:9/v1 + KAUTO_LLM_KEY=sk-test 后：
  llm.resolve(explicit_model="unit-test-model") -> base=http://127.0.0.1:9/v1, model=unit-test-model
  llm.resolve("unit-test-model")                -> base=unit-test-model,          model=trae/deepseek-v4.1-flash
llmio.py:103 写的正是后者。`llm_call(prompt, model=...)` 于是把模型名当请求地址，
而面板/kauto iterate 指定的模型被悄悄丢弃。宿主 runner.ts 会把 llmApiKey 写进
KAUTO_LLM_KEY，所以 `if base and key` 分支必然命中，这不是冷门路径。

## 缺陷 B（逐字探测输出）

  llm.resolve(prefer="external") -> CRASH UnboundLocalError
      cannot access local variable 'gw' where it is not associated with a value
llm.py:335 在 `if prefer != "external"` 之外无条件读 `gw["listening"]`。
"""
import ast
import json
import os
import sys
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from kauto import llm, llmio

results = []
_KEYS = ("KAUTO_LLM_BASE", "KAUTO_LLM_KEY", "KAUTO_LLM_MODEL",
         "KAUTO_LLM_PROVIDER", "OPENAI_API_KEY")
_saved = {k: os.environ.get(k) for k in _KEYS}


def reset(**ov):
    for k in _KEYS:
        os.environ.pop(k, None)
    for k, v in ov.items():
        if v:
            os.environ[k] = v


class FakeResp:
    """一次最小 SSE 流：一行 content + [DONE]，不发任何网络请求。"""

    def __init__(self, lines):
        self.lines = lines

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def __iter__(self):
        return iter(self.lines)


try:
    # ── 1) model 必须进 body.model，不得变成 base ──────────────────────
    reset(KAUTO_LLM_BASE="http://127.0.0.1:9/v1", KAUTO_LLM_KEY="sk-test")
    captured = {}

    def fake_urlopen(req, timeout=None):
        captured["url"] = req.full_url
        captured["body"] = json.loads(req.data.decode("utf-8"))
        return FakeResp([
            b'data: {"choices":[{"delta":{"content":"ok"}}]}\n',
            b"data: [DONE]\n",
        ])

    call_error = ""
    out = ""
    try:
        with mock.patch.object(llmio.urllib.request, "urlopen", fake_urlopen):
            out = llmio.llm_call("prompt", model="unit-test-model", retries=0)
    except Exception as e:
        # 旧代码把模型名当 base，urllib 会先抛 unknown url type；
        # 这里收住它，让下面的断言给出可读的 FAIL 而不是中断整个测试。
        call_error = type(e).__name__ + ": " + str(e)[:100]
    print("call_error =", call_error or "(none)")
    print("url        =", captured.get("url"))
    print("body.model =", (captured.get("body") or {}).get("model"))
    results.append(("请求 URL 用真实 base，不含模型名",
                    captured.get("url") == "http://127.0.0.1:9/v1/chat/completions"))
    results.append(("body.model 是调用方指定的模型",
                    (captured.get("body") or {}).get("model") == "unit-test-model"))
    results.append(("确实拿到了流式文本", out.strip() == "ok"))
    results.append(("不因非法 URL 在 Request 构造处崩溃", not call_error))

    # ── 2) prefer=external 不崩，且返回可判定的 ok ──────────────────────
    reset()
    fake_gw = {"listening": False, "base": "http://127.0.0.1:8326/v1",
               "has_key": False}
    with mock.patch.object(llm, "_dsh_keys", lambda: {}), \
         mock.patch.object(llm, "_port_open", lambda *a, **k: False), \
         mock.patch.object(llm, "gateway_available", lambda *a, **k: fake_gw):
        try:
            r = llm.resolve(prefer="external")
            crashed = False
        except Exception as e:
            r, crashed = {}, True
            print("crash:", type(e).__name__, str(e)[:110])
    print("external ok =", r.get("ok"), "crashed =", crashed)
    results.append(("prefer=external 不抛 UnboundLocalError", not crashed))
    results.append(("prefer=external 返回可判定的 ok 字段",
                    r.get("ok") is False))
    results.append(("external 失败原因不谎称网关未监听",
                    r.get("ok") is False
                    and "网关" not in str(r.get("reason", ""))))

    # ── 3) AST：llmio 调 llm.resolve 不得再传位置参数 ───────────────────
    tree = ast.parse((Path(__file__).resolve().parent.parent / "kauto" /
                      "llmio.py").read_text(encoding="utf-8"))
    bad_calls = []
    for n in ast.walk(tree):
        if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                and n.func.attr == "resolve" and n.args):
            bad_calls.append(n.lineno)
    print("resolve 位置参数调用行:", bad_calls)
    results.append(("llmio 不再把 model 当位置参数传给 resolve", not bad_calls))
finally:
    for k, v in _saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v

print("\n=== 汇总 ===")
bad = 0
for n, ok in results:
    print("  " + ("PASS" if ok else "FAIL") + "  " + n)
    bad += 0 if ok else 1
print()
print("全部通过" if bad == 0 else str(bad) + " 项未通过")
raise SystemExit(1 if bad else 0)