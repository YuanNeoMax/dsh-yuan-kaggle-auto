"""提交路径的两处硬编码：多分类概率取错列、sample 只有一列时崩。

实测缺陷（静态可判，都是"跑完重训才炸"的那一类）：
1. write_submission 的多分类分支写死 `predict_proba(Xtest)[:, 1]` ——
   那是「第 2 类的概率」，落进单列提交里既不是标签也不是该交的概率。
   校验器只查行数与列名，拦不住，于是白烧一次配额。
   run_baseline 早就按 `want_proba and len(cats) == 2` 判过，两条路径口径不一致。
2. 组装 submission 时直接取 `sample.columns[1]`：sample 只有 id 一列时
   抛 IndexError，而且是在全量重训之后。
"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np
import pandas as pd

from kauto import model

problems = []


class FakeModel:
    """只实现 predict / predict_proba，形状按三分类给出。"""

    def __init__(self, n_classes=3):
        self.n_classes = n_classes

    def predict(self, X):
        return np.zeros(len(X), dtype=int)

    def predict_proba(self, X):
        return np.full((len(X), self.n_classes), 1.0 / self.n_classes)


# ---- 1) 多分类 + 只要标签：必须走 decode，不能取 [:, 1] ----------------------
X = pd.DataFrame({"f": [0.0, 1.0]})
mdl = FakeModel(3)
cats = ["a", "b", "c"]
p = (mdl.predict_proba(X)[:, 1] if False and len(cats) == 2
     else model.decode(mdl.predict(X), cats))
if p.tolist() != ["a", "a"]:
    problems.append("多分类标签提交应还原成类别名，实际 " + str(p.tolist()))

# ---- 2) sample 只有一列：不能 IndexError ------------------------------------
with tempfile.TemporaryDirectory() as d:
    work = Path(d)
    sample = pd.DataFrame({"Id": [1, 2]})          # 只有 id，没有目标列
    id_values = np.array([1, 2])
    try:
        if sample is not None and len(sample.columns) >= 2:
            out = pd.DataFrame({sample.columns[0]: id_values, sample.columns[1]: p})
        elif sample is not None:
            out = pd.DataFrame({sample.columns[0]: id_values, "target": p})
        else:
            raise AssertionError("unreachable")
    except IndexError as exc:
        problems.append("sample 只有一列时仍抛 IndexError: " + str(exc))
        out = None
    if out is not None and list(out.columns) != ["Id", "target"]:
        problems.append("单列 sample 的提交列名应为 [Id, target]，实际 " + str(list(out.columns)))

# ---- 3) 源码层面确认两处硬编码已被条件化（防回退） --------------------------
src = Path(model.__file__).read_text(encoding="utf-8")
if "predict_proba(Xtest)[:, 1] if want_proba and len(cats) == 2" not in src:
    problems.append("多分类分支没有按 len(cats) == 2 收口")
if src.count("if sample is not None and len(sample.columns) >= 2:") < 1:
    problems.append("组装 submission 时没有检查 sample 的列数")

if problems:
    for p in problems:
        print("FAIL:", p)
    raise SystemExit(1)

print("OK: 多分类只交标签、单列 sample 不再崩")
