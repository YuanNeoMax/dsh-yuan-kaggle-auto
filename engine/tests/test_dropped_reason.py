"""丢弃类别列时必须留下"为什么丢"，且"频次编码失效"不等于"这列没用"。

两个回归：
1. build_matrix 的 report 只有 categorical_dropped（列名列表）与一个名叫
   hash_degraded 的键 —— 但哈希编码从未实现过，这些列其实是直接丢的。
   只留列名时无法区分「编码后退化成常数」与「待预测侧大半没见过」。
2. 等频列的频次编码必然退化（两个取值各占一半 -> 都被映射成 0.5），
   而这样的列本身往往有信息（各 50% 的二值标记）。旧逻辑把它当退化列丢掉，
   等于因为编码方式选错而删掉一个真实特征。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pandas as pd

from kauto.model import build_matrix

META = {"id_col": "row_id", "target": "target", "target_cols": ["target"]}

# Name   : 每行都不同 -> 待预测侧 100% 没见过 -> 丢弃（覆盖率先判）
# Ticket : 训练集两档各 50% -> 频次编码退化成常数 -> 改序数编码保留
# zone   : 训练集两档各 50%，但测试集全是新取值 -> 仍然丢弃
# city   : 正常列 -> 频次编码
# empty_num : 参考帧里整列缺失 -> 编码后全 NaN -> 被 keep 剔掉（必须记账）
TRAIN = pd.DataFrame({
    "row_id": [1, 2, 3, 4, 5, 6],
    "Name": ["n1", "n2", "n3", "n4", "n5", "n6"],
    "Ticket": ["a", "a", "a", "b", "b", "b"],
    "zone": ["n", "n", "n", "s", "s", "s"],
    "city": ["bj", "sh", "bj", "gz", "sh", "bj"],
    "empty_num": [float("nan")] * 6,
    "target": [0, 1, 0, 1, 0, 1],
})
TEST = pd.DataFrame({
    "row_id": [7, 8, 9, 10, 11],
    "Name": ["n7", "n8", "n9", "n10", "n11"],
    "Ticket": ["a", "b", "a", "b", "a"],
    "zone": ["e", "w", "e", "w", "e"],
    "city": ["bj", "sh", "gz", "bj", "sh"],
    "empty_num": [float("nan")] * 5,
})

(tr, te), feats, cat, report = build_matrix([TRAIN, TEST], TRAIN, META)
reasons = report["categorical_dropped_reason"]

print("保留:", feats)
print("丢弃:", report["categorical_dropped"])
print("序数:", report.get("categorical_ordinal"), report.get("categorical_ordinal_levels"))
print("理由:", reasons)

problems = []

# 1) Name 按覆盖率丢弃，理由必须说"覆盖率"而不是"档"
if "Name" not in reasons:
    problems.append("Name 应被丢弃（待预测侧全没见过），实际没理由")
elif "覆盖率" not in reasons["Name"]:
    problems.append("Name 的理由没说是覆盖率：" + reasons["Name"])

# 2) zone 同样按覆盖率丢弃
if "zone" not in reasons:
    problems.append("zone 应被丢弃（测试集全是新取值），实际没理由")
elif "覆盖率" not in reasons["zone"]:
    problems.append("zone 的理由没说是覆盖率：" + reasons["zone"])

# 3) Ticket 等频 -> 序数编码保留，且真的在特征里
if "Ticket" in report["categorical_dropped"]:
    problems.append("Ticket 是等频列，应改序数编码保留，不该丢")
if "Ticket" not in feats:
    problems.append("Ticket 应保留在特征里，实际 feats=" + str(feats))
if tr["Ticket"].nunique(dropna=True) != 2:
    problems.append("Ticket 序数编码后应有 2 个不同取值，实际 " + str(tr["Ticket"].nunique(dropna=True)))
if report.get("categorical_ordinal_levels", {}).get("Ticket") != 2:
    problems.append("Ticket 的档位数应记为 2：" + str(report.get("categorical_ordinal_levels")))
if pd.isna(te["Ticket"]).any():
    problems.append("Ticket 在测试集里的取值都在训练集出现过，不该有缺失")

# 4) 正常列仍走频次编码
if "city" not in feats:
    problems.append("city 应保留，实际 feats=" + str(feats))
if "city" in reasons:
    problems.append("city 是正常列，不该出现在丢弃理由里")

# 5) 理由与 dropped 列表必须一致，不能有"写了理由但列还在"
for name in reasons:
    if name not in report["categorical_dropped"]:
        problems.append("理由里的 " + name + " 不在 dropped 列表里")
for name in report["categorical_dropped"]:
    if name not in reasons:
        problems.append("丢弃的 " + name + " 没有理由")

# 6) 被丢弃的列必须同时出现在 degraded 里（baseline.json 靠它暴露）
for gone in report["categorical_dropped"]:
    if gone not in report["categorical_hash_degraded"]:
        problems.append(gone + " 不在 degraded 列表里")

# 7) 整列缺失的数值列被 keep 静默剔掉过 —— 必须记账，
#    否则 report 说它在 numeric_native 里、矩阵里却没有，事后核对不上。
if "dropped_all_missing" not in report:
    problems.append("report 缺少 dropped_all_missing 键")
else:
    if "empty_num" not in report["dropped_all_missing"]:
        problems.append("empty_num 整列缺失，应记进 dropped_all_missing："
                        + str(report["dropped_all_missing"]))
    if "empty_num" in feats:
        problems.append("empty_num 不该留在特征里")
    if "empty_num" in report["categorical_dropped"]:
        problems.append("empty_num 是数值列，不该混进 categorical_dropped")

if problems:
    for p in problems:
        print("FAIL:", p)
    raise SystemExit(1)

print("OK: 等频列改序数编码保留，其余丢弃都带可行动理由")
