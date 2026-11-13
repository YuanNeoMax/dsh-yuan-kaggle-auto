"""验证 prune 的结构化摘要：exit code 不能当删除数量用。

背景：cmd_prune 原来只 print 人类可读文本，工具层 kaggle_prune 的返回里
只有一个 exit code —— 而 exit 0 既可能是"删了 12 个"，也可能是"本来
就没有可删的"。同一个 0 表示两件事，调用方无法区分。

这个测试断言三处出口都给出机器可读的 removed / freed_bytes。
"""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(tempfile.mkdtemp(prefix="kauto-prune-"))
os.environ["KAUTO_ROOT"] = str(ROOT)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import cli  # noqa: E402

results = []


def make_work():
    work = ROOT / "work" / "demo-comp"
    (work / "archive").mkdir(parents=True, exist_ok=True)
    (work / "meta.json").write_text("{}", encoding="utf-8")
    for name, size in (("gen_keep1", 10), ("gen_zzz1", 20), ("gen_zzz2", 30)):
        d = work / name
        d.mkdir(exist_ok=True)
        (d / "candidate.py").write_text("x = 1\n", encoding="utf-8")
        (d / "pred.npy").write_bytes(b"0" * size)
    (work / "archive" / "keep1").mkdir(exist_ok=True)
    (work / "best_node.txt").write_text("keep1\n", encoding="utf-8")
    return work


def run(args):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = cli.cmd_prune(args)
    text = buf.getvalue()
    # _p 用 indent=2 输出多行 JSON，所以从后往前试每个 "{" 起点，
    # 取第一个能整体解析的（JSON 总在输出末尾）。
    payload = None
    for at in range(len(text) - 1, -1, -1):
        if text[at] != "{":
            continue
        try:
            parsed = json.loads(text[at:].strip())
        except ValueError:
            continue
        if isinstance(parsed, dict):
            payload = parsed
            break
    return code, payload, text


class Args:
    slug = "demo-comp"
    dry_run = True
    yes = False


work = make_work()

print("=== 1) dry-run 报出候选数与字节数，且不删 ===")
code, payload, text = run(Args())
print(f"   exit={code} payload={payload}")
results.append(("dry-run 有结构化摘要", code == 0 and payload is not None))
results.append((
    "dry-run 说清了有多少可删",
    payload is not None
    and payload.get("dry_run") is True
    and payload.get("removed") == 0
    and payload.get("removable") == 2
    and payload.get("protected") == 1
    and payload.get("candidates") == 3,
))
results.append(("dry-run 真的没删", (work / "gen_zzz1").exists() and (work / "gen_zzz2").exists()))

print("\n=== 2) 不加 --yes 也不删，且说明原因 ===")
Args.dry_run = False
Args.yes = False
code, payload, text = run(Args())
print(f"   exit={code} payload={payload}")
results.append((
    "未加 --yes 时退出码 2 且写明未删",
    code == 2 and payload is not None and payload.get("removed") == 0
    and payload.get("note") == "未加 --yes，未删除",
))
results.append(("未加 --yes 真的没删", (work / "gen_zzz1").exists()))

print("\n=== 3) 真删时报出删了几个、释放多少 ===")
Args.yes = True
code, payload, text = run(Args())
print(f"   exit={code} payload={payload}")
results.append((
    "真删有 removed 与 freed_bytes",
    code == 0 and payload is not None
    and payload.get("dry_run") is False
    and payload.get("removed") == 2
    # 不硬编码字节数：文件内容长度改一次断言就假失败。
    # 要断言的是"报告的释放量等于它自己统计的可删量"。
    and payload.get("freed_bytes") == payload.get("removable_bytes")
    and payload.get("freed_bytes") > 0
    and payload.get("failed") == [],
))
results.append(("真删只删可删的", not (work / "gen_zzz1").exists()
                and not (work / "gen_zzz2").exists()
                and (work / "gen_keep1").exists()))

print("\n=== 4) 无可删时 exit 0 但 removed 是 0，而不是假装删过 ===")
code, payload, text = run(Args())
print(f"   exit={code} payload={payload}")
results.append((
    "无可删时 removed 为 0",
    code == 0 and payload is not None
    and payload.get("removed") == 0
    and payload.get("removable") == 0,
))

shutil.rmtree(ROOT, ignore_errors=True)

failed = [name for name, ok in results if not ok]
print()
if failed:
    print("FAILED:", ", ".join(failed))
    sys.exit(1)
print(f"all {len(results)} checks passed")
