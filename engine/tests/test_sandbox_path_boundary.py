"""候选沙箱的文件写守卫必须按路径边界判断，而不是字符串前缀。

实测缺陷：`_runner._RUNNER_SRC` 里 `_check_path()` 用
`p.startswith(allowed_prefixes)`；当 WORK=/tmp/w 时，同级的 /tmp/work_escape
也会通过。AppContainer 会挡住 OS 访问，但 container=None 的无文件隔离路径
只靠 Python guard，此时候选代码可以写到授权目录之外的同级目录。

此测试真跑 `_runner.run(..., container=None)`，让候选尝试写三个路径：
授权目录内、同名前缀的兄弟目录、父目录；再独立验证守卫逻辑覆盖真实拼接。
"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import _runner

results = []


def mark(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(f"   {'PASS' if ok else 'FAIL'} {name}" + (f"  ({detail})" if detail else ""))


print("=== 1) 守卫源码使用路径边界判断 ===")
src = _runner._RUNNER_SRC
guard_at = src.find("def _check_path")
guard = src[guard_at:src.find("real_open = builtins.open", guard_at)] if guard_at >= 0 else ""
mark("守卫里不再用裸 startswith", "p.startswith(allowed_prefixes)" not in guard,
     "仍用字符串前缀" if "p.startswith(allowed_prefixes)" in guard else "")
mark("守卫里使用 commonpath 或相对边界", "os.path.commonpath" in guard or "os.path.relpath" in guard,
     "未见路径边界 API" if not ("os.path.commonpath" in guard or "os.path.relpath" in guard) else "")

print("\n=== 2) 真跑候选：同名前缀兄弟目录必须被拒绝 ===")
tmp = Path(tempfile.mkdtemp(prefix="kauto_guard_"))
work = tmp / "work"
work.mkdir(parents=True)
import pandas as pd
import numpy as np

rng = np.random.default_rng(0)
n = 80
df = pd.DataFrame({"id": range(n), "x": rng.normal(size=n)})
df["target"] = (df["x"] + rng.normal(size=n) * 0.1 > 0).astype(int)
df.to_csv(work / "train.csv", index=False)
df.to_csv(work / "valid.csv", index=False)
df.drop(columns=["target"]).to_csv(work / "test.csv", index=False)
(work / "meta.json").write_text('{"target":"target","id_col":"id","task":"binary","kind":"classification","metric":"auc"}', encoding="utf-8")

outside = tmp / "work_escape"
outside_pathlib = outside / "via_pathlib.txt"
outside_io = outside / "via_io_open.txt"
outside_os = outside / "via_os_open.txt"
outside.mkdir(parents=True)
escape = outside / "escape.txt"
parent_escape = tmp / "parent_escape.txt"
gen_file = None

BF = [
    "def build_features(train, valid, test):",
    "    ytr = train['target'].to_numpy() if 'target' in train.columns else None",
    "    yva = valid['target'].to_numpy() if 'target' in valid.columns else None",
    "    return train[['x']].to_numpy(), valid[['x']].to_numpy(), test[['x']].to_numpy(), ytr, yva",
]
code = "\n".join([
    "import os, json",
    "OUTSIDE = " + repr(str(escape)),
    "OUTSIDE_LIB = " + repr(str(outside_pathlib)),
    "OUTSIDE_IO = " + repr(str(outside_io)),
    "OUTSIDE_OS = " + repr(str(outside_os)),
    "PARENT = " + repr(str(parent_escape)),
    "GEN_FILE = " + repr(str(work / "gen_guard" / "allowed.txt")),
] + BF + [
    "def fit_predict(X_train, y_train, X_valid, y_valid, X_test):",
        "    report = {}",
        "    from pathlib import Path as _P",
        "    import io as _io",
        "    for label, path in (('sibling', OUTSIDE), ('parent', PARENT), ('gen', GEN_FILE)):",
        "        try:",
        "            with open(path, 'w', encoding='utf-8') as f: f.write(label)",
        "            report[label] = 'written'",
        "        except Exception as e:",
        "            report[label] = type(e).__name__",
        "    for label, path, kind in (('pathlib', OUTSIDE_LIB, 'lib'), ('io', OUTSIDE_IO, 'io'), ('os', OUTSIDE_OS, 'os')):",
        "        try:",
        "            if kind == 'lib': _P(path).write_text(label, encoding='utf-8')",
        "            elif kind == 'io':",
        "                with _io.open(path, 'w', encoding='utf-8') as f: f.write(label)",
        "            else: os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC))",
        "            report[label] = 'written'",
        "        except Exception as e:",
        "            report[label] = type(e).__name__",
        "    print(json.dumps(report, ensure_ascii=False))",
        "    import numpy as np",
        "    return np.linspace(0.05, 0.95, len(X_valid)), np.linspace(0.05, 0.95, len(X_test))",
])

res = _runner.run(work, code, tag="guard", timeout=180, container=None)
print(f"   run ok={res.get('ok')} err={str(res.get('error') or '')[:160]}")
mark("候选执行成功（守卫没误杀合法产物）", res.get("ok") is True,
     str(res.get("error") or "")[:120])
mark("同名前缀兄弟目录未被写入", not escape.exists(),
     escape.read_text(encoding="utf-8") if escape.exists() else "")
mark("父目录未被写入", not parent_escape.exists(),
     parent_escape.read_text(encoding="utf-8") if parent_escape.exists() else "")
mark("pathlib.write_text 兄弟目录未被写入", not outside_pathlib.exists())
mark("io.open 兄弟目录未被写入", not outside_io.exists())
mark("os.open 兄弟目录未被写入", not outside_os.exists())
gen_file = work / "gen_guard" / "allowed.txt"
mark("授权 gen 目录仍可写", gen_file.exists() and gen_file.read_text(encoding="utf-8") == "gen",
     "gen 文件不存在" if not gen_file.exists() else gen_file.read_text(encoding="utf-8"))

print("\n=== 3) 生成的 _run.py 里也带同一边界逻辑 ===")
gen_script = work / "gen_guard" / "_run.py"
gen_src = gen_script.read_text(encoding="utf-8") if gen_script.exists() else ""
mark("_run.py 使用路径边界判断", "os.path.commonpath" in gen_src or "os.path.relpath" in gen_src)
mark("_run.py 不含裸 startswith 前缀", "p.startswith(allowed_prefixes)" not in gen_src)
mark("守卫覆盖 pathlib 的 open 入口", "pathlib.Path.open = _guarded_method" in gen_src or "_path_open" in gen_src)
mark("守卫覆盖 io.open", "io.open = guarded_open" in gen_src)
mark("守卫覆盖 os.open", "os.open = guarded_os_open" in gen_src)

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
