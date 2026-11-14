"""R57：多列输出型提交必须逐列自检。

真实缺陷（D:/mumu/_probe_r57.py，引擎 venv 实测）：
  A second-col huge 1e15: PASS(no raise)
  C second-col constant 0: PASS(no raise)
  D second-col unique text: PASS(no raise)
  E official range, second-col 5.0: PASS(no raise)
第一列相同的值却会被拦（B / F 控制组 RAISE）。
根因：subcheck.check 的 `val_cols[0]` 与官方 range 的
`val_cols_present[0]` 都只挑第一预测列；probability matrix / one-hot
这类 sample_submission 有多列，第二列起等于没查。

多列概率矩阵中「某类概率恒为 0」是合法的，所以不能把单列的
min_classes 判据逐列照搬：判整个预测矩阵的取值数即可。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np
import pandas as pd

from kauto import subcheck

FAILED: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    if ok:
        print(f"  PASS  {name}")
    else:
        print(f"  FAIL  {name}  ({detail})")
        FAILED.append(name)


n = 24
ids = [f"{i:04d}" for i in range(n)]
good = np.linspace(0.1, 0.9, n)
test = pd.DataFrame({"id": ids})


def frame(a, b, c=None):
    data = {"id": ids, "a": a, "b": b}
    if c is not None:
        data["c"] = c
    return pd.DataFrame(data)


def sample_for(out):
    return pd.DataFrame({k: (np.zeros(len(out)) if k != "id" else ids) for k in out.columns})


def raises(out, rules=None):
    try:
        info = subcheck.check(out, sample_for(out), "id", test, rules=rules)
        return False, info
    except subcheck.SubmissionInvalid as e:
        return True, str(e)


print("=== 1) 第二列起的异常值必须被拦 ===")
raised, info = raises(frame(good, np.full(n, 1e15)))
print(f"   第二列 1e15 → raised={raised} {str(info)[:110]}")
check("第二列异常大值被拦", raised, "旧实现只查第一列，1e15 被放过")

raised, info = raises(frame(good, [f"x{i}" for i in range(n)]))
print(f"   第二列自由文本 → raised={raised} {str(info)[:110]}")
check("第二列自由文本被拦", raised, "几乎每行都不同的文本被放过")

mixed = np.array([0.5] * (n // 2) + ["oops"] * (n // 2), dtype=object)
raised, info = raises(frame(good, mixed))
print(f"   第二列混入文本 → raised={raised} {str(info)[:110]}")
check("第二列非数值内容被拦", raised, "数值列混字符串被放过")

raised, info = raises(frame(good, good, np.full(n, 1e15)))
print(f"   第三列 1e15 → raised={raised} {str(info)[:110]}")
check("第三列异常大值也被拦", raised, "只补查了第二列同样会漏")

print("\n=== 2) 官方 range 要覆盖全部预测列 ===")
raised, info = raises(frame(good, np.full(n, 5.0)), rules={"range": [0.0, 1.0]})
print(f"   range[0,1] + 第二列 5.0 → raised={raised} {str(info)[:110]}")
check("官方 range 第二列越界被拦", raised, "第二层同样只看第一列")

print("\n=== 3) 不能误伤合法的多列概率矩阵与既有单列路径 ===")
ok, info = raises(frame(good, good, np.zeros(n)))
print(f"   三列概率矩阵（一类恒为 0）→ raised={ok}")
check("某类概率恒为 0 仍合法", not ok, "逐列套 min_classes 会误杀合法矩阵")
if not ok and isinstance(info, dict):
    check("报告写明检查了几个预测列", info.get("prediction_columns_checked") == 3,
          str(info.get("prediction_columns_checked")))
else:
    check("报告写明检查了几个预测列", False, "未拿到返回字典")

single_label = pd.DataFrame({"id": ids, "target": [["low", "mid", "high"][i % 3] for i in range(n)]})
s_lbl = pd.DataFrame({"id": ids, "target": ["low"] * n})
try:
    r = subcheck.check(single_label, s_lbl, "id", test)
    ok_lbl = r.get("prediction_kind") == "label"
except subcheck.SubmissionInvalid as e:
    ok_lbl = False
    print("   字符串标签单列异常:", str(e)[:100])
check("单列字符串标签仍通过", ok_lbl)

single_num = pd.DataFrame({"id": ids, "target": good})
s_num = pd.DataFrame({"id": ids, "target": np.zeros(n)})
try:
    r = subcheck.check(single_num, s_num, "id", test)
    ok_num = r.get("prediction_kind") == "numeric"
except subcheck.SubmissionInvalid as e:
    ok_num = False
    print("   数值单列异常:", str(e)[:100])
check("单列数值仍通过", ok_num)

raised, _ = raises(pd.DataFrame({"id": ids, "target": np.full(n, 1e15)}))
check("单列异常大值仍被拦（回归）", raised)
raised, _ = raises(pd.DataFrame({"id": ids, "target": np.full(n, 5.0)}),
                   rules={"range": [0.0, 1.0]})
check("单列官方 range 越界仍被拦（回归）", raised)

print("\n=== 汇总 ===")
if FAILED:
    print(f"  {len(FAILED)} 项未通过：", FAILED)
    raise SystemExit(1)
print("全部通过")
