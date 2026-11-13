"""validate 的输出与判据：不许出现"没查过却报 PASS"。

背景：cli._validate_local 原来在缺 test.csv 时把 submission 自己当 test 传进去，
id 对齐比较的两侧是同一份数据，恒真；而 _iter_checks 在拿不到逐项结论时又硬写
columns/rows/ids/empty/finite 五行 PASS。两处叠起来，屏幕上是一屏"全绿"，
其中至少两条根本没执行过。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pandas as pd  # noqa: E402

from kauto import cli, subcheck  # noqa: E402


FAILED: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    if ok:
        print(f"  PASS  {name}")
    else:
        print(f"  FAIL  {name}  ({detail})")
        FAILED.append(name)


def main() -> int:
    out = pd.DataFrame({"Id": [1, 2, 3], "target": [0, 1, 0]})
    sample = pd.DataFrame({"Id": [1, 2, 3], "target": [0, 0, 0]})

    # 1. test=None：跳过 id 顺序对齐，但不许崩、也不许把 submission 当 test
    result = subcheck.check(out, sample, "Id", None)
    check("test=None 仍能完成结构校验", result.get("rows") == 3, str(result.get("rows")))

    # 2. test=None 时 id 与 sample 的格式比对仍要起作用（前导零那条）
    bad = pd.DataFrame({"Id": ["1", "2", "3"], "target": [0, 1, 0]})
    zero = pd.DataFrame({"Id": ["001", "002", "003"], "target": [0, 0, 0]})
    try:
        subcheck.check(bad, zero, "Id", None)
        check("id 格式不一致被拦下", False, "没有抛 SubmissionInvalid")
    except subcheck.SubmissionInvalid as e:
        check("id 格式不一致被拦下", "前导零" in str(e), str(e)[:120])

    # 3. _iter_checks 只报真拿到的事实
    rows = list(cli._iter_checks(result))
    names = [r[0] for r in rows]
    check("没有伪造的 ids 行", "ids" not in names, str(names))
    check("没有伪造的 empty/finite 行", "empty" not in names and "finite" not in names, str(names))
    check("报出真实的 shape", any(n == "shape" for n in names), str(names))
    check("shape 带行数列数", any("3 行" in (r[2] or "") for r in rows), str(rows))

    # 4. 官方 range 的浮点容差：表示误差放行，真越界照拦
    tiny = pd.DataFrame({"Id": [1, 2, 3], "target": [0.0, 1.0000000000000002, 0.5]})
    try:
        subcheck.check(tiny, pd.DataFrame({"Id": [1, 2, 3], "target": [0.5, 0.5, 0.5]}),
                       "Id", None, rules={"range": [0, 1]})
        check("1e-16 级的浮点越界放行", True)
    except subcheck.SubmissionInvalid as e:
        check("1e-16 级的浮点越界放行", False, str(e)[:120])
    over = pd.DataFrame({"Id": [1, 2, 3], "target": [0.0, 1.5, 0.5]})
    try:
        subcheck.check(over, pd.DataFrame({"Id": [1, 2, 3], "target": [0.5, 0.5, 0.5]}),
                       "Id", None, rules={"range": [0, 1]})
        check("真的越界仍被拦", False, "没有抛 SubmissionInvalid")
    except subcheck.SubmissionInvalid as e:
        check("真的越界仍被拦", "取值在" in str(e), str(e)[:120])

    # 5. 只有 problems 时全部报 FAIL，不掺 PASS
    only = list(cli._iter_checks({"problems": ["id 列与 test.csv 不对齐"]}))
    check("problem 一律报失败", all(r[1] is False for r in only), str(only))
    check("problem 保留原文", "不对齐" in (only[0][0] if only else ""), str(only))

    print()
    if FAILED:
        print(f"{len(FAILED)} 项失败：{FAILED}")
        return 1
    print("validate 输出自检全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
