"""验证 notebook-only 比赛在早期就被拦住。

实测缺陷：`notebook_only` 只是被记进 meta，**没有任何拦截动作**。
于是这类比赛会正常下载数据、跑完 baseline/iterate/blend/write-sub，
直到 submit 那一刻才发现根本交不上去 —— 前面全白跑。
"""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import cli, kapi

results = []

print("=== 1) prepare 必须在写盘之前把 submittable 放进 meta ===")
#
# 原来这条断言是 `'meta["submittable"] = False' in src` —— 只要文件里出现过
# 那行字符串就算通过。可是那行排在 `storage.write_json(meta.json)` **之后**：
# 返回值里有 submittable，落盘的那份没有。静态字符串断言对顺序一无所知，
# 于是它一直是绿的。现在改成检查两个语句的**先后位置**。
import inspect
from kauto import prep
src = inspect.getsource(prep.prepare)
flag_at = src.find('meta["submittable"] = False')
dump_at = src.find('storage.write_json(work / "meta.json", meta)')
has_flag = flag_at != -1 and dump_at != -1 and flag_at < dump_at
has_print = "只能提交 notebook" in src
print(f"   submittable 赋值在写盘之前: {has_flag} (flag@{flag_at} dump@{dump_at})")
print(f"   有显式告警文案: {has_print}")
results.append(("prepare 在写盘前标记不可提交", has_flag))
results.append(("prepare 有告警", has_print))

print("\n=== 2) submit 必须拦住 notebook-only ===")
src_submit = inspect.getsource(cli.cmd_submit)
has_block = "notebook_only" in src_submit and "return 3" in src_submit
print(f"   cmd_submit 检查 notebook_only: {has_block}")
results.append(("submit 拦截", has_block))

print("\n=== 3) 实测拦截行为 ===")
# 造一个 notebook-only 的 work 目录
w = kapi.WORK_DIR / "nbo-t"
w.mkdir(parents=True, exist_ok=True)
src_dir = kapi.WORK_DIR / "demo-comp"
for f in ("submission.csv", "sample_submission.csv", "baseline.json",
          "meta.json", "submission_provenance.json"):
    if (src_dir / f).exists():
        shutil.copy(src_dir / f, w / f)
m = json.loads((w / "meta.json").read_text(encoding="utf-8"))
m["notebook_only"] = True
(w / "meta.json").write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")

# 直接调 cmd_submit 的等价逻辑：用 argparse 命名空间
class Args:
    slug = "nbo-t"
    yes = True
    message = "t"
    expect = None
    wait = False
    wait_timeout = 60
    poll_interval = 5

rc = cli.cmd_submit(Args())
print(f"   返回码: {rc}（3 表示被拦）")
ok3 = rc == 3
print(f"   → 被拦: {ok3}")
results.append(("实测被拦", ok3))

print("\n=== 4) 普通比赛不应被误拦 ===")
class Args2:
    slug = "demo-comp"
    yes = False      # 不加 --yes，走 dry-run
    message = "t"
    expect = None
    wait = False
    wait_timeout = 60
    poll_interval = 5

rc2 = cli.cmd_submit(Args2())
print(f"   返回码: {rc2}（2 表示 dry-run，未提交）")
ok4 = rc2 == 2
print(f"   → 未被误拦: {ok4}")
results.append(("普通比赛不误拦", ok4))

print("\n=== 5) 实测：prepare 落盘的 meta.json 里必须有 submittable ===")
# 静态顺序断言能防回退，但它证明不了「写进去的东西真的在文件里」。
# 这里真跑一次 prepare（本地夹具、不联网），再读回 meta.json。
try:
    meta_out = prep.prepare("nbo-write", local_dir=str(kapi.ROOT / "fixtures" / "demo-comp"),
                            use_skill=False)
    on_disk = json.loads((kapi.WORK_DIR / "nbo-write" / "meta.json").read_text(encoding="utf-8"))
    got = ("submittable" in on_disk) and on_disk["submittable"] == meta_out.get("submittable")
    print(f"   返回值 submittable={meta_out.get('submittable')} 落盘={on_disk.get('submittable', '<缺>')}")
except Exception as e:
    got = False
    print(f"   跑不起来: {type(e).__name__}: {e}")
results.append(("meta.json 与返回值一致", got))
shutil.rmtree(kapi.WORK_DIR / "nbo-write", ignore_errors=True)

# 清理
shutil.rmtree(w, ignore_errors=True)

print("\n=== 汇总 ===")
bad = 0
for n, ok in results:
    print(f"  {'PASS' if ok else 'FAIL'}  {n}")
    bad += 0 if ok else 1
print()
print("全部通过" if bad == 0 else f"{bad} 项未通过")
raise SystemExit(1 if bad else 0)
