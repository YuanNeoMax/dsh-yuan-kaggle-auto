"""验证按组切分时把"验证集实际多大"记下来。

背景：group 分支按整组选，遇到一组占多数时（90% 的行属于同一个人），
chosen 只要一组就 acc >= n_valid，验证集于是变成 90% —— 而 meta 里只有
strategy=group，看不出 CV 已经不是"留出 20%"这件事了。

切法不改（破坏整组隔离比 CV 偏斜更糟），但占比必须可见。
"""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(tempfile.mkdtemp(prefix="kauto-group-"))
os.environ["KAUTO_ROOT"] = str(ROOT)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd  # noqa: E402

from kauto import prep  # noqa: E402

results = []
data = ROOT / "data"
data.mkdir(parents=True, exist_ok=True)

# 90% 的行属于 user A，10% 属于 user B；user 是高基数实体列，
# 所以 detect_split_strategy 会选 group。
# 20 个用户：一个占 900 行，其余 19 个各 5 行。
# uniq=20 刚好过"低基数类别特征"的下限，且 uniq <= 有效行数的一半。
rows = []
for i in range(900):
    rows.append({"user": "u_huge", "f1": i, "target": i % 2})
for u in range(19):
    for k in range(5):
        rows.append({"user": f"u{u}", "f1": u * 10 + k, "target": k % 2})
train = pd.DataFrame(rows)
train.to_csv(data / "train.csv", index=False)
pd.DataFrame({"id": range(100), "target": [0] * 100}).to_csv(data / "sample_submission.csv", index=False)

err = io.StringIO()
with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
    meta = prep.prepare("group-demo", valid_frac=0.2, seed=7, local_dir=str(data), use_skill=False)

split_info = meta.get("split_strategy") or {}
valid_rows = int(meta.get("n_valid_rows") or 0)
total = int(meta.get("n_train_rows") or 0) + valid_rows
share = valid_rows / max(1, total)
print(f"strategy={split_info.get('strategy')} by={split_info.get('by')}")
print(f"valid={valid_rows} total={total} share={share:.2f}")
print(f"recorded share={split_info.get('group_valid_share')} groups={split_info.get('group_count')}")
print("stderr tail:", err.getvalue().strip().splitlines()[-1:] or "(empty)")

results.append(("切分走了 group", split_info.get("strategy") == "group"))
results.append(("记录了实际占比", isinstance(split_info.get("group_valid_share"), float)))
results.append((
    "记录的占比等于真实切出来的比例",
    abs(float(split_info.get("group_valid_share") or -1) - share) < 0.01,
))
results.append(("占比超 40% 时真的告警", "按组切分后验证集占" in err.getvalue()))
results.append(("记录了选了几组", int(split_info.get("group_count") or 0) >= 1))

shutil.rmtree(ROOT, ignore_errors=True)

failed = [name for name, ok in results if not ok]
print()
if failed:
    print("FAILED:", ", ".join(failed))
    sys.exit(1)
print(f"all {len(results)} checks passed")
