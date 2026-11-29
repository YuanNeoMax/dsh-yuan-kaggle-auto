"""LLM 会话旁路观测 —— 把 Kaggle CLI 引擎的推理请求落盘，供插件只读展示。

观测对象是引擎调用模型时发生了什么(prompt / response / model / effort / 耗时 / 成功失败)，
不是 DSH 自己的会话。这些信息原本只在 llmio.llm_call 的内存里，跑完就丢。

旁路铁律: 写不进去绝不能让迭代失败。sidecar 失败一律静默吞掉 —— 磁盘满、
目录被占、JSON 序列化异常都不影响主流程。这与 journal / trials 的必须落盘不同。

落点: <work>/llm_session.jsonl，一行一条 JSON，只追加不重写。坏行由读取侧跳过。
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any

# `record_llm` is called from `ThreadPoolExecutor` workers (iter.iterate runs
# candidates in parallel, `--parallel` defaults to 3). Reading the file to count
# lines and then appending is a read-modify-write with no lock: three threads
# that all see N lines all write N+1, and the incremental reader
# (`read_events(since_line)` drops `no <= since_line`) then loses every record
# after the first with that number — silently, because a duplicate looks like a
# normal line. Serialise the counter and the append together.
_LINE_LOCK = threading.Lock()

SESSION_FILE = "llm_session.jsonl"
MAX_TEXT = 20000


def enabled() -> bool:
    """KAUTO_OBSERVE=0/false/off/no 关闭；缺省与 1 开启。"""
    return os.environ.get("KAUTO_OBSERVE", "1").strip().lower() not in {
        "0", "false", "off", "no",
    }


def session_path(root: str | Path) -> Path:
    return Path(root) / SESSION_FILE


def _next_line(path: Path) -> int:
    try:
        if not path.exists():
            return 1
        text = path.read_text(encoding="utf-8", errors="replace")
        return sum(1 for line in text.splitlines() if line.strip()) + 1
    except Exception:
        return 1


def record_llm(
    root: str | Path,
    slug: str,
    stage: str,
    model: str,
    prompt: str,
    response: str,
    seconds: float,
    effort: str | None = None,
    diag: str | None = None,
    ok: bool = True,
    node: str | None = None,
    key: str | None = None,
) -> None:
    """追加一条观测记录；任何异常都吞掉。

    key 参数是刻意的安全阀: 调用方误传的凭证会被收进来但绝不写盘。
    """
    if not enabled():
        return
    # An EMPTY root is not "the current directory". `llm_call` passes
    # `observe.get("root") or ""`, so every caller that does not thread a work
    # root (the LLM contract tests, any external user of llm_call) used to write
    # `llm_session.jsonl` into the PROCESS CWD — one file per invocation, in
    # whatever directory the engine happened to run from. Nothing to observe
    # without a competition root, so write nothing.
    if not str(root or "").strip():
        return
    try:
        path = session_path(root)
        path.parent.mkdir(parents=True, exist_ok=True)
        # Count and append under ONE lock: `_next_line` reads the whole file, so
        # two parallel candidates that both see N lines would both write N+1 and
        # the incremental reader (which drops `no <= since_line`) would silently
        # lose the second one.
        with _LINE_LOCK:
            row = {
                "line": _next_line(path),
                "ts": int(time.time() * 1000),
                "slug": str(slug or ""),
                "stage": str(stage or ""),
                "model": str(model or ""),
                "effort": str(effort or "") if effort else None,
                "prompt": str(prompt or "")[:MAX_TEXT],
                "response": str(response or "")[:MAX_TEXT],
                "seconds": round(float(seconds or 0), 3),
                "diag": str(diag or "")[:1000] if diag else None,
                "ok": bool(ok),
                "node": str(node or "") if node else None,
            }
            with path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    except Exception:
        pass


def read_events(root: str | Path, since_line: int = 0) -> list[dict]:
    """读回观测记录；坏行跳过，只返回行号大于 since_line 的。"""
    out: list[dict] = []
    try:
        path = session_path(root)
        if not path.exists():
            return out
        text = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return out
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            if not isinstance(row, dict):
                continue
            no = row.get("line")
            if not isinstance(no, int) or no <= since_line:
                continue
            out.append(row)
        except Exception:
            continue
    return out
