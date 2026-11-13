"""候选子进程的环境必须不带宿主凭据（S4）。

## 缺陷

`_runner.run()` 原来是 `env = {**os.environ, ...}` —— 父进程环境**整份继承**。
而 `llm.apply()` 会把解析到的通道 key 写进 `os.environ["KAUTO_LLM_KEY"]`，
于是候选代码（LLM 生成、跑在沙箱里的陌生 Python）只要
`os.environ.get("KAUTO_LLM_KEY")` 就拿到了真实的模型 API key。

AppContainer 那层拦的是文件系统，Python 的 open 守卫拦的也是文件，
两者都管不到 `os.environ`。所以这一层必须自己挡住。

## 判据

真跑一次候选（不依赖网络、不依赖 AppContainer），在候选里打印看到的
KAUTO_LLM_KEY；它必须是空。同时确认 PATH 这类必需的变量还在 ——
白名单写漏了会让候选起不来，那是另一种失败。
"""
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import _runner

results = []


def mark(name, ok):
    results.append((name, bool(ok)))
    print(f"   {'PASS' if ok else 'FAIL'} {name}")


print("=== 1) 白名单本身 ===")
mark("KAUTO_LLM_KEY 不在白名单", "KAUTO_LLM_KEY" not in _runner._CANDIDATE_ENV_KEYS)
mark("KAUTO_LLM_BASE 不在白名单", "KAUTO_LLM_BASE" not in _runner._CANDIDATE_ENV_KEYS)
mark("KAGGLE_API_TOKEN 不在白名单", "KAGGLE_API_TOKEN" not in _runner._CANDIDATE_ENV_KEYS)
mark("PATH 在白名单", "PATH" in _runner._CANDIDATE_ENV_KEYS)
mark("SYSTEMROOT 在白名单", "SYSTEMROOT" in _runner._CANDIDATE_ENV_KEYS)

print("\n=== 2) 真跑一次候选，看它能看到什么 ===")
tmp = Path(tempfile.mkdtemp(prefix="kauto_cenv_"))
work = tmp / "work" / "env-comp"
work.mkdir(parents=True)
import pandas as pd

rng = __import__("numpy").random.default_rng(0)
n = 120
df = pd.DataFrame({"id": range(n), "x": rng.normal(size=n)})
df["target"] = (df["x"] + rng.normal(size=n) * 0.1 > 0).astype(int)
df.to_csv(work / "train.csv", index=False)
df.to_csv(work / "valid.csv", index=False)
df.drop(columns=["target"]).to_csv(work / "test.csv", index=False)
(work / "meta.json").write_text(json.dumps(
    {"target": "target", "id_col": "id", "task": "binary", "kind": "classification",
     "metric": "auc"}), encoding="utf-8")

# build_features 的契约是返回 5 元组（Xtr, Xva, Xte, y_tr, y_va）——
# 执行器在 build_features 阶段就把 target 从 DataFrame 里剥掉了（结构性禁写），
# 标签必须自己从 y 通道带出来。返回 3 个会让候选在解包处就崩，
# 那样这个测试会「通过」得毫无意义：它测的是环境，却死在签名上。
BF = [
    "def build_features(train, valid, test):",
    "    ytr = train['target'].to_numpy() if 'target' in train.columns else None",
    "    yva = valid['target'].to_numpy() if 'target' in valid.columns else None",
    "    return train[['x']].to_numpy(), valid[['x']].to_numpy(), test[['x']].to_numpy(), ytr, yva",
]
code = "\n".join([
    "import os, json",
] + BF + [
    "def fit_predict(X_train, y_train, X_valid, y_valid, X_test):",
        "    seen = os.environ.get('KAUTO_LLM_KEY', '')",
        "    print(json.dumps({'seen_key': seen}))",
        "    from sklearn.linear_model import LogisticRegression",
        "    m = LogisticRegression().fit(X_train, y_train)",
        "    return m.predict_proba(X_valid)[:, 1], m.predict_proba(X_test)[:, 1]",
])

os.environ["KAUTO_LLM_KEY"] = "sk-should-never-leak"
os.environ["KAGGLE_API_TOKEN"] = "should-never-leak-either"
try:
    res = _runner.run(work, code, timeout=180, container=None)
finally:
    os.environ.pop("KAUTO_LLM_KEY", None)
    os.environ.pop("KAGGLE_API_TOKEN", None)

print(f"   ok={res.get('ok')} err={str(res.get('error'))[:200]}")
mark("候选跑成功（白名单没写漏必需变量）", res.get("ok") is True)

stdout_seen = ""
for key in ("stdout", "output"):
    val = res.get(key)
    if isinstance(val, str):
        stdout_seen += val
# run() 不回传 stdout，所以再看它写下的产物里有没有痕迹
leak_files = []
for p in work.rglob("*"):
    if p.is_file() and p.suffix in {".py", ".txt", ".json", ".log"}:
        try:
            if "sk-should-never-leak" in p.read_text(encoding="utf-8", errors="replace"):
                leak_files.append(p.name)
        except OSError:
            pass
mark("产物里没有 key 明文", not leak_files)

print("\n=== 3) 候选自己报出来的环境 ===")
# run() 的返回体里带 ok/n_valid/n_test，不带候选的 stdout；
# 所以用一个更直接的探针：单独起一次只回环境摘要的候选。
probe = "\n".join([
    "import os, json",
] + BF + [
    "def fit_predict(X_train, y_train, X_valid, y_valid, X_test):",
        "    keys = sorted(os.environ)",
        "    raise RuntimeError('ENVKEYS:' + ','.join(keys))",
])
res2 = _runner.run(work, probe, timeout=180, tag="envprobe", container=None)
err = str(res2.get("error") or "")
# 注意：traceback 里除了真正的报错行，还会回显候选自己的源码行
# （`raise RuntimeError("ENVKEYS:" + ...)`）—— 只取「ENVKEYS: 后面跟着
# 一长串逗号分隔名字」的那一行，否则会解析到源码片段，得出「候选只看到
# 2 个变量」这种假结论（实测踩过一次：真值有 22 个）。
keys_lines = [seg for seg in err.splitlines() if "ENVKEYS:" in seg]
keys_line = max(keys_lines, key=lambda s: s.count(","), default="")
seen_keys = set(k.strip() for k in keys_line.split("ENVKEYS:", 1)[-1].strip().split(",") if k.strip()) if keys_line else set()
print(f"   候选看到 {len(seen_keys)} 个变量")
mark("候选看不到 KAUTO_LLM_KEY", "KAUTO_LLM_KEY" not in seen_keys)
mark("候选看不到 KAGGLE_API_TOKEN", "KAGGLE_API_TOKEN" not in seen_keys)
mark("候选仍能看到 PATH", "PATH" in seen_keys or "Path" in seen_keys)

print("\n=== 汇总 ===")
bad = [n for n, ok in results if not ok]
for n, ok in results:
    if not ok:
        print(f"  FAIL {n}")
print()
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)