"""R61：比赛已明确关闭提交时，run --yes 也必须在真提交前停下。

cmd_run 开头调 _deadline_gate() 查到 submissionsDisabled=true 之后，只把
skip_iterate 设为 True（不白跑几十分钟迭代），但末尾 if args.yes: 仍直连
skillbridge.submit；而 cmd_submit 用同一道门在 --yes 前硬拦并返回 4。
同一条外部副作用（推进 Kaggle）两条路径的守卫不一致。

这组测试真调 cmd_run，把 prepare/baseline/write-sub 换成桩，
skillbridge.submit 记录调用；断言关闭的比赛不会触发任何外部提交动作。
"""
import argparse
import io
import sys
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kauto import cli, kapi, skillbridge, submit

results = []


def mark(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(f"  {'PASS' if ok else 'FAIL':4s} {name}" + (f"  ({detail})" if detail else ""))


def run_cmd_run(*, closed: bool):
    """真跑 cmd_run；所有本地阶段用桩，只有提交动作被记录。"""
    args = argparse.Namespace(
        slug="closed-comp", rounds=0, folds=2, seed=42, valid_frac=0.2,
        local=None, model=None, target=None, message="r61", no_skill=True,
        split=None, no_intel=True, parallel=1, search="tree",
        no_leakcheck=False, same_family=False, folds_for_oof=0,
        no_blend=True, blend_top_k=6, yes=True, wait=False,
        wait_timeout=900, poll_interval=20, no_container=True,
        expect=None,
    )
    gate = ({"ok": False, "reason": "提交入口已关闭",
            "url": "https://www.kaggle.com/competitions/closed-comp/leaderboard"}
           if closed else {"ok": True, "deadline": "2030-01-01T00:00:00Z"})
    submitted = []
    prepared = []
    def fake_submit(*a, **k):
        submitted.append((a, k))
        return {"confirmed": True, "exit": 0, "output": "Submitted."}

    def fake_prepare(*a, **k):
        prepared.append("prepare")
        return {"ok": True, "submittable": True}

    def fake_baseline(*a, **k):
        return {"valid_score": 0.8}

    def fake_write_sub(slug):
        return {"submission": str(kapi.work_dir(slug) / "submission.csv")}

    def fake_available():
        return {"vendored": False}

    def fake_validate(*a, **k):
        return {"passed": True, "output": "shape ok"}

    def fake_gate(slug):
        return {"ok": True, "reason": "", "text": ""}

    buf_out, buf_err = io.StringIO(), io.StringIO()
    with mock.patch.object(submit, "_deadline_gate", return_value=gate), \
         mock.patch.object(cli.prep, "prepare", side_effect=fake_prepare), \
         mock.patch.object(cli.model, "run_baseline", side_effect=fake_baseline), \
         mock.patch.object(cli, "_write_sub", side_effect=fake_write_sub), \
         mock.patch.object(cli.skillbridge, "available", side_effect=fake_available), \
         mock.patch.object(cli.skillbridge, "validate", side_effect=fake_validate), \
         mock.patch.object(cli, "_pre_submit_gate", side_effect=fake_gate), \
         mock.patch.object(cli.skillbridge, "submit", side_effect=fake_submit), \
         redirect_stdout(buf_out), redirect_stderr(buf_err):
        code = cli.cmd_run(args)
    return code, submitted, prepared, buf_out.getvalue(), buf_err.getvalue()


print("=== 1) 明确关闭的比赛：run --yes 不得真提交 ===")
code, submitted, prepared, out, err = run_cmd_run(closed=True)
print(f"   exit={code} submitted={len(submitted)} prepared={prepared}")
mark("仍产出本地基线 submission", prepared == ["prepare"] and "write-sub" in out)
mark("退出码是截止门专用的 4", code == 4, f"got {code}")
mark("没有触发外部提交", submitted == [], f"calls={len(submitted)}")
mark("输出点明比赛已关闭", "关闭" in err or "关闭" in out)
mark("steps 记录 pre-submit 被拦", "deadline" in out and "\"ok\": false" in out.lower())

print("\n=== 2) 仍在收的比赛：--yes 照常提交（门不能误杀）===")
code2, submitted2, prepared2, out2, err2 = run_cmd_run(closed=False)
print(f"   exit={code2} submitted={len(submitted2)}")
mark("正常路径退出码 0", code2 == 0, f"got {code2}")
mark("正常路径真提交一次", len(submitted2) == 1, f"calls={len(submitted2)}")
mark("submit 收到 confirm=True", bool(submitted2) and submitted2[0][1].get("confirm") is True)

print("\n=== 汇总 ===")
bad = [n for n, ok, _ in results if not ok]
for n, ok, _ in results:
    if not ok:
        print(f"  FAIL {n}")
print("全部通过" if not bad else f"{len(bad)} 项未通过")
raise SystemExit(1 if bad else 0)
