"""submission 自检：真正提交前的最后一道闸。

宁可在这里报错，也不要交上去一个"行数表头都对、数值全错"的文件——
Kaggle 的提交次数是最贵的东西，一次废提交换不回来。

## 两层判据

**第一层（本地结构）**：列名、行数、id 对齐、重复 id、空值、取值分布。
这些不需要任何外部信息，永远可跑。

**第二层（官方规则）**：从比赛**评测页原文**抽出来的硬约束
（`rules` 参数）。评测页常写本地看不出来的东西，例如 titanic 的
"exactly 418 entries plus a header row … error if you have extra columns"。

这一层为什么值得加：kaggle-skill 的 platform notes 明确记录
**一次报错的提交照样占用当日配额**。所以能提前读到官方约束，
就把"会不会白烧一次"从猜测变成可判定。

`rules` 缺省为 None（未读评测页）时行为与以前完全一致 ——
新增能力不能改变既有调用路径的结果。
"""
from __future__ import annotations

import numpy as np
import pandas as pd


class SubmissionInvalid(RuntimeError):
    pass


def check(out: pd.DataFrame, sample: pd.DataFrame | None, id_col: str,
          test: pd.DataFrame | None, min_classes: int = 2,
          rules: dict | None = None) -> dict:
    problems: list[str] = []

    if sample is not None:
        if list(map(str, out.columns)) != list(map(str, sample.columns)):
            problems.append(f"列名不一致：{list(out.columns)} vs {list(sample.columns)}")
        if len(out) != len(sample):
            problems.append(f"行数不一致：{len(out)} vs {len(sample)}")

        first = sample.columns[0]
        if first in out.columns:
            a = out[first].astype(str).to_numpy()

            # 与 test.csv 对齐（防止顺序错位）。test 为 None 表示本地没有
            # test.csv —— 此时**跳过**这条，而不是拿 submission 自己跟自己比。
            # 旧调用点传的是 `test or out`，那条比较恒真、看起来 PASS 其实什么
            # 都没查过。
            if test is not None and (first in test.columns or id_col in test.columns):
                tcol = first if first in test.columns else id_col
                b = test[tcol].astype(str).to_numpy()
                if len(a) == len(b) and not np.array_equal(a, b):
                    problems.append("id 列与 test.csv 不对齐")

            # 与 sample_submission 对齐（防止**格式**错位）。
            # 实测踩到的场景：sample 里 id 是 "001","002"（带前导零的字符串），
            # 而生成的 submission 被读成 "1","2"。两者是不同的值，
            # Kaggle 会判"id 不匹配"，但早期只跟 test.csv 比，看不出问题。
            c = sample[first].astype(str).to_numpy()
            if len(a) == len(c) and not np.array_equal(a, c):
                problems.append(
                    "id 列与 sample_submission 不一致"
                    f"（前几个：{a[:3].tolist()} vs {c[:3].tolist()}）"
                    "—— 常见原因是 id 被当成数字读入，丢了前导零或精度")

    # 重复 id：Kaggle 会直接拒绝。正常路径不会产生重复，
    # 但下游任何一次错误的 concat/merge 都可能造成，而本地看不出来。
    dup_col = sample.columns[0] if sample is not None else id_col
    if dup_col in out.columns:
        n_dup = int(out[dup_col].astype(str).duplicated().sum())
        if n_dup:
            problems.append(f"id 列有 {n_dup} 个重复值（Kaggle 会拒绝重复 id）")

    if out.isna().any().any():
        bad = [c for c in out.columns if out[c].isna().any()]
        problems.append(f"存在空值列：{bad}")

    id_names = {id_col}
    if sample is not None:
        id_names.add(sample.columns[0])
    val_cols = [c for c in out.columns if c not in id_names]
    prediction_columns_checked = len(val_cols)
    if not val_cols:
        problems.append("没有预测列")
        n_unique, is_numeric_col = 0, False
    else:
        # 逐列体检，不能只看 val_cols[0]。
        #
        # 实测缺陷：多列输出型提交（概率矩阵 / one-hot）首列之后有 N 个预测列，
        # 旧实现只取第一列做量级 / 取值数 / 标签检查，第二列起放 1e15、常数、
        # 自由文本甚至拼进来的字符串都能通过，校验器报"全绿"，一次废提交照样
        # 烧掉当日配额（D:/mumu/_probe_r57.py 实测 4 个 PASS）。
        #
        # 边界：多分类概率矩阵里某一类概率恒为 0 是合法的，所以 min_classes
        # 判据不能逐列照搬（那样会误杀合法矩阵），要看整块预测矩阵的取值数。
        numeric_parts: list[np.ndarray] = []
        label_only = True
        label_unique = 0
        for c in val_cols:
            col = out[c]
            v = pd.to_numeric(col, errors="coerce")
            n_bad = int(v.isna().sum())
            if n_bad == 0:
                label_only = False
                arr = v.to_numpy(dtype=float)
                numeric_parts.append(arr)
                if arr.size and float(np.nanmax(np.abs(arr))) > 1e12:
                    problems.append(f"预测列 {c} 出现异常大值")
            elif n_bad == len(col):
                # 完全非数值 → 类别标签列（多分类提交的是 "high"/"mid"/"low"）。
                s = col.astype(str)
                nunique_lbl = int(s.nunique(dropna=True))
                n_rows_lbl = len(s)
                if col.isna().any():
                    problems.append(f"预测列 {c} 存在空值")
                elif nunique_lbl < 1:
                    problems.append(f"预测列 {c} 没有有效取值")
                elif n_rows_lbl >= 10 and nunique_lbl >= n_rows_lbl * 0.95:
                    # 几乎每行一个不同值 —— 多半是误交了 id / 自由文本，不是类别标签。
                    problems.append(
                        f"预测列 {c} 有 {nunique_lbl} 种取值、共 {n_rows_lbl} 行（几乎每行都不同），"
                        "看起来不是类别标签（可能误交了 id 或原始文本）")
                label_unique = max(label_unique, nunique_lbl)
            else:
                # 一半能转数值、一半转不了：几乎肯定是拼错列或混入了原始文本。
                label_only = False
                problems.append(f"预测列 {c} 混有非数值内容（{n_bad} 格无法转为数值）")

        if numeric_parts:
            merged = np.concatenate([a[np.isfinite(a)] for a in numeric_parts])
            n_unique = int(pd.Series(merged).nunique()) if merged.size else 0
            if n_unique < min_classes:
                problems.append(f"预测列只有 {n_unique} 个不同取值（模型可能没训练起来）")
            is_numeric_col = True
        elif label_only:
            # 整块都是字符串标签：走 label 语义，单列行为与从前一致。
            n_unique, is_numeric_col = label_unique, False
        else:
            # 只剩混合列，problems 已经记下原因，这里只保证变量有值。
            n_unique, is_numeric_col = label_unique, True

    if problems:
        raise SubmissionInvalid("submission 自检失败：" + "；".join(problems))

    # ── 第二层：官方评测页的硬约束 ─────────────────────────────────────────
    #
    # 放在第一层之后：结构问题（列名/行数/id）是更根本的错，先报它们；
    # 官方规则在这一层再补"结构对了但违反官方口径"的漏网情形。
    official: list[str] = []
    applied: dict = {}
    if rules:
        want_rows = rules.get("rows")
        if isinstance(want_rows, int) and want_rows != len(out):
            official.append(
                f"评测页要求恰好 {want_rows} 行，实际 {len(out)} 行")

        want_cols = rules.get("columns")
        if isinstance(want_cols, int) and want_cols != len(out.columns):
            official.append(
                f"评测页要求恰好 {want_cols} 列，实际 {len(out.columns)} 列（{list(out.columns)}）")

        allowed = rules.get("allowed_columns")
        if isinstance(allowed, list) and allowed:
            extra = [c for c in out.columns if str(c) not in {str(a) for a in allowed}]
            if extra:
                official.append(
                    f"评测页点名只允许 {allowed}，多出了 {extra}")

        rng = rules.get("range")
        if isinstance(rng, list) and len(rng) == 2:
            lo, hi = float(rng[0]), float(rng[1])
            val_cols_present = [c for c in out.columns if c not in
                                {id_col, sample.columns[0] if sample is not None else id_col}]
            if val_cols_present:
                # 官方 range 同样覆盖**全部**预测列：只查第一列时，
                # 多列概率矩阵第二列写 5.0 也能"通过"约束（实测漏检）。
                pieces = [pd.to_numeric(out[c], errors="coerce").to_numpy(dtype=float)
                          for c in val_cols_present]
                arr = np.concatenate(pieces) if pieces else np.array([])
                finite = arr[np.isfinite(arr)]
                # 浮点容差：clip 过的概率列偶尔落在 1.0000000000000002，
                # 那是 float32 转 float64 的表示误差，不是违规值。真要违规的
                # （1.5、-0.2）依然会被拦住。
                eps = 1e-9 * max(1.0, abs(lo), abs(hi))
                if finite.size and (finite.min() < lo - eps or finite.max() > hi + eps):
                    official.append(
                        f"评测页要求取值在 [{lo}, {hi}]，实际 "
                        f"[{float(finite.min()):.4g}, {float(finite.max()):.4g}]")
        applied = {k: rules[k] for k in ("rows", "columns", "allowed_columns", "range")
                   if k in rules}

    if official:
        raise SubmissionInvalid(
            "submission 违反官方评测页约束：" + "；".join(official))

    return {"rows": int(len(out)), "columns": [str(c) for c in out.columns],
            "n_unique_values": int(n_unique),
            "prediction_kind": "numeric" if is_numeric_col else "label",
            "prediction_columns_checked": prediction_columns_checked,
            "official_rules_applied": applied}
