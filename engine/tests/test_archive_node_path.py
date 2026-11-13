"""归档节点 id 的路径穿越（S3 同类漏项）。

## 缺陷

`slug` 早就在宿主与引擎两侧被拦住了，但 `archive/<node_id>` 是同类漏项：
`kaggle_restore` 与 `kaggle_oof` 的 node 来自调用方，引擎把它直接拼进路径。
`--node ../../x` 既能把归档写到工作树外，也能让 `oof` 读取并**执行**
落在那里的一份 candidate.py；`--node --force` 则被 argparse 当成开关。

## 判据（行为级，不看源码里有没有 safe_node 这三个字）

1. 合法 id 原样返回，非法 id 抛错；
2. archive_node / restore_node 在**拼路径之前**就拒绝，工作树外没有新目录落地；
3. CLI 的 main() 归一化：`kauto restore <slug> --node ../../etc` 退出码为 2 且
   不在 work 外建目录。
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ENGINE))

from kauto import archive, kapi

results = []


def mark(name, ok):
    results.append((name, bool(ok)))
    print(f"   {'PASS' if ok else 'FAIL'} {name}")


def rejects(fn, value):
    try:
        fn(value)
        return False
    except Exception:
        return True


print("=== 1) safe_node 的语法 ===")
mark("真 id 原样返回", kapi.safe_node("3f2a9c1b4d5e") == "3f2a9c1b4d5e")
mark("下划线与连字符允许", kapi.safe_node("n_1-a") == "n_1-a")
for bad in ["../../etc", "..", "a/b", "a\\b", "--force", "-n", " node", "node "]:
    mark(f"拒绝 {bad!r}", rejects(kapi.safe_node, bad))
mark("拒绝空字符串", rejects(kapi.safe_node, ""))
mark("拒绝 None", rejects(kapi.safe_node, None))
mark("拒绝 65 字符", rejects(kapi.safe_node, "a" * 65))

print("\n=== 2) 归档必须在拼路径之前拦住 ===")
tmp = Path(tempfile.mkdtemp(prefix="kauto-node-"))
work = tmp / "work"
work.mkdir()
outside = tmp / "escaped"

before = sorted(p.name for p in tmp.iterdir())
bad_archive = rejects(lambda v: archive.archive_node(v, "../../escaped"), work)
bad_restore = rejects(lambda v: archive.restore_node(v, "../../escaped"), work)
mark("archive_node 拒绝穿越 id", bad_archive)
mark("restore_node 拒绝穿越 id", bad_restore)
mark("work 外没有新目录落地", sorted(p.name for p in tmp.iterdir()) == before)
mark("escaped 目录不存在", not outside.exists())

print("\n=== 3) 合法 id 仍然能归档与还原 ===")
gen = work / "gen_abc123"
gen.mkdir(parents=True)
(gen / "candidate.py").write_text("print('hi')\n", encoding="utf-8")
(gen / "result.json").write_text("{}", encoding="utf-8")
try:
    got = archive.archive_node(work, "abc123", meta={"score": 0.5})
    ok_archive = True
except Exception as exc:
    ok_archive = False
    got = repr(exc)
mark("archive_node 接受合法 id", ok_archive)
mark("归档目录按 id 命名", (work / "archive" / "abc123").is_dir())
try:
    archive.restore_node(work, "abc123")
    ok_restore = True
except Exception as exc:
    ok_restore = False
    print("   restore error:", exc)
mark("restore_node 接受合法 id", ok_restore)

print("\n=== 4) CLI 在 argv 层就挡住 ===")
env = dict(os.environ)
env["PYTHONPATH"] = str(ENGINE)
env["PYTHONIOENCODING"] = "utf-8"


def run_cli(*argv):
    return subprocess.run(
        [sys.executable, "-m", "kauto.cli", *argv],
        cwd=str(tmp),
        env=env,
        capture_output=True,
        text=True,
        # The engine prints Chinese; a GBK console locale would decode those
        # UTF-8 bytes wrongly and hand back stderr=None.
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )


proc = run_cli("restore", "titanic", "--node", "../../etc")
mark("restore 退出码非 0", proc.returncode != 0)
mark("错误里点名 node 语法", "节点" in (proc.stderr + proc.stdout))
mark("work 外仍然没有 escaped", not outside.exists())

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
