"""README 必须跟上代码：关键能力不能只在代码里存在。

## 为什么需要这个测试

前 19 轮审计往代码里加了一堆能力，但 README 一直停在旧版本 ——
实测时 8 项关键能力一个都没写进去（结构禁写 / AppContainer / Job Object /
提交溯源 / 收据 / 自适应超时 / 数据概览 / 切分指纹）。

对一个工具来说，**用户看到的门面文档过期，比代码有 bug 更影响可用性**：
他会按文档去用，然后发现行为对不上。

## 2026-11-14 修正：这个测试以前从不执行

它原来读的是 `Path("README.md")`，而 run_all_tests 的 cwd 是 `engine/` ——
那里没有 README.md，于是 `needs_file` 直接 SKIP，一 SKIP 就是几个月。
这期间 README 里的数字全烂了（实测写着「23 个 kaggle_* 工具」而代码里是 26 个、
「66 项回归测试」而实际 86 项）。

现在的做法：
- README 从**仓库根**定位（`engine/` 的上一级），找不到才 SKIP；
- 模块清单用 `engine/kauto/*.py` 的真实文件名去 README 里找，而不是反过来解析 README 的目录树；
- 数量声明只校验**引擎自己那部分**（`engine/run_all_tests.py` 的注册数），
  TS 层的数字由 `tests/readme-claims.test.ts` 负责。

## 每加一个关键模块，就在 KEY_CAPABILITIES 里加一条
"""
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parent
REPO = ENGINE.parent

# 插件包只分发 engine/，不带仓库根的 README —— 那是布局差异，不是引擎缺陷。
readme_path = REPO / "README.md"
if not readme_path.exists():
    print("SKIP  README.md 不在仓库根（插件包里只有 engine/）")
    raise SystemExit(77)

readme = readme_path.read_text(encoding="utf-8")
results = []

# 每项： (能力名, README 里必须出现的关键词, 对应模块文件)
KEY_CAPABILITIES = [
    ("结构禁写（valid 无 target）", "结构禁写", "kauto/_runner.py"),
    ("AppContainer 文件隔离", "AppContainer", "kauto/appcontainer.py"),
    ("Job Object 资源限制", "Job Object", "kauto/winjob.py"),
    ("提交溯源", "provenance", "kauto/iter.py"),
    ("提交收据", "receipt", "kauto/cli.py"),
    ("自适应超时", "timebudget", "kauto/timebudget.py"),
    ("数据概览", "dataoverview", "kauto/dataoverview.py"),
    ("切分指纹", "切分指纹", "kauto/prep.py"),
    ("多列输出型提交", "多列输出", "kauto/prep.py"),
    ("notebook-only 早拦", "notebook-only", "kauto/prep.py"),
    ("融合相关性过滤 + 验收门", "相关性", "kauto/blend.py"),
    ("节点归档", "archive", "kauto/archive.py"),
    ("行数契约", "行数契约", "kauto/_runner.py"),
]

print("=== README 覆盖检查 ===")
missing = 0
for name, kw, module in KEY_CAPABILITIES:
    mod_exists = (ENGINE / module).exists()
    in_readme = kw.lower() in readme.lower()
    if mod_exists and not in_readme:
        missing += 1
        print(f"  缺   {name:28s}（模块 {module} 存在，但 README 没提「{kw}」）")
    elif in_readme:
        print(f"  OK   {name}")
    else:
        print(f"  --   {name}（模块不存在，跳过）")

print()
print(f"缺失 {missing} 项" if missing else "全部覆盖")
results.append(("README 覆盖关键能力", missing == 0))

print("\n=== 每个模块都在 README 里出现过 ===")
actual = sorted(p.name for p in (ENGINE / "kauto").glob("*.py"))
main_mods = [m for m in actual if m != "__init__.py"]
not_listed = [m for m in main_mods if m not in readme]
print(f"   实际模块:   {len(main_mods)} 个")
print(f"   未提及的:   {not_listed}")
ok2 = len(not_listed) == 0
print(f"   → 全提及: {ok2}")
results.append(("每个引擎模块都在 README 里出现过", ok2))

print("\n=== 引擎测试数量声明与实际注册数一致 ===")
registered = len(re.findall(r'^\s+"(test_[a-z0-9_]+\.py)",', (ENGINE / "run_all_tests.py").read_text(encoding="utf-8"), re.M))
claims = [int(n) for n in re.findall(r"(?:回归测试|引擎 Python 回归)\D{0,8}(\d+) 项", readme)]
claims += [int(n) for n in re.findall(r"(\d+) 项回归测试", readme)]
print(f"   README 声明: {claims}")
print(f"   实际注册:   {registered} 项")
ok3 = bool(claims) and all(c == registered for c in claims)
if not claims:
    print("   报告: README 里没有找到引擎测试数量声明（都无法核对，按失败处理）")
print(f"   → 一致: {ok3}")
results.append(("引擎测试数量声明与实际注册数一致", ok3))

print("\n=== 汇总 ===")
bad = 0
for n, ok in results:
    print(f"  {'PASS' if ok else 'FAIL'}  {n}")
    bad += 0 if ok else 1
print()
print("全部通过" if bad == 0 else f"{bad} 项未通过")
raise SystemExit(1 if bad else 0)
