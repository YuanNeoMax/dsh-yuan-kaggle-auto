"""待预测侧少一列时，baseline 不能整条挂掉。

实测缺陷：build_matrix 对整个特征循环用的是裸下标 `df[c]`（频次编码、
覆盖率统计、pd.to_numeric 都是）。train.csv 有、test.csv 没有的列，
会让 baseline 抛 KeyError —— 而 Kaggle 上"测试集少一列"很常见
（题面给的 test 只含提交需要的列、description 里才提到额外列）。
正确行为是丢掉这一列并说明理由，不是崩掉整条链路。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd

from kauto.model import build_matrix

META = {"id_col": "row_id", "target": "target", "target_cols": ["target"]}

# extra_num / extra_cat 只在训练侧存在
TRAIN = pd.DataFrame({
    "row_id": [1, 2, 3, 4],
    "extra_num": [1.5, 2.5, 3.5, 4.5],
    "extra_cat": ["a", "b", "a", "b"],
    "city": ["bj", "sh", "bj", "gz"],
    "target": [0, 1, 0, 1],
})
TEST = pd.DataFrame({
    "row_id": [5, 6, 7],
    "city": ["bj", "sh", "gz"],
})

try:
    (tr, te), feats, cat, report = build_matrix([TRAIN, TEST], TRAIN, META)
except KeyError as exc:
    print("FAIL: 缺列直接抛 KeyError:", exc)
    raise SystemExit(1)

reasons = report["categorical_dropped_reason"]
print("特征:", feats)
print("理由:", reasons)

problems = []
if "extra_num" in feats:
    problems.append("extra_num 在待预测侧不存在，不该留在特征里")
if "extra_cat" in feats:
    problems.append("extra_cat 在待预测侧不存在，不该留在特征里")
if "extra_num" not in reasons or "待预测侧没有这一列" not in reasons["extra_num"]:
    problems.append("extra_num 应带「待预测侧没有这一列」的理由：" + str(reasons))
if "city" not in feats:
    problems.append("city 两侧都有，应保留，实际 " + str(feats))
if list(tr.columns) != list(te.columns):
    problems.append("编码后训练与待预测的特征列必须一致：" + str(list(tr.columns)) + " vs " + str(list(te.columns)))

if problems:
    for p in problems:
        print("FAIL:", p)
    raise SystemExit(1)

print("OK: 待预测侧缺列被丢弃并留下理由，其余列正常")
