# 项目现状快照

> 最后更新：2026-11-15（审计 17 条 + 66 条自审修复完成；离线进展洞察 `kaggle_insights` 已对齐 fail-closed 指纹判据，回归运行器不再把普通文案误判为失败，候选沙箱写守卫改用路径边界，skillbridge.validate 保留两路输出并对致命 stderr fail-closed，skillbridge.submit 合并 stdout/stderr 回执）。
> 这份文件的用途：**新会话接手时，5 分钟读完知道现在在哪、下一步做什么**。
> 与 `ARCH.md` 的分工：ARCH 讲"结构长什么样"，这里讲"现在什么状态"。

## 审计修复后的现状（2026-11-14）

对插件做了一次完整审计（17 条发现），逐条修完之后的状态变化。逐条说明见 `docs/AUDIT-FIXES.md`。

| 项 | 修复前 | 修复后 |
|---|---|---|
| TypeScript 测试 | 231 项 | **353 项**（31 文件全通过） |
| 构建产物 | `lib/index.js` 87 kB / `lib/client.js` 28 kB | 116.41 kB / 56.03 kB，另加 17 个 `.d.ts` |
| npm 包内容 | 417 文件 / tarball 1.05 MB（含运行产物） | **152 文件 / 531 kB**，`engine/work/` 零条目 |
| 面板路由守卫 | 只验 cookie 名前缀 | HMAC 验签 + 过期 + Origin/Host |
| 新增文件 | — | `src/auth.ts`、`src/slug.ts`、`tsconfig.types.json`、`engine/kauto/quarantine.py`、`engine/tests/test_candidate_env.py`、`engine/tests/test_quarantine.py`、`engine/tests/test_archive_node_path.py`、`tests/slug.test.ts`、`tests/panel-contract.test.ts`、`docs/AUDIT-FIXES.md` |

### 两个仍然有效的注意点

1. **依赖已装上，lockfile 策略仍未定**。`node_modules` 里的 `@deepseek-ai/dsh-tools` 已读回 `0.2.2-rc.2`、`cordis` 读回 `4.1.0`，与声明一致。但仓库里同时有 `package-lock.json`（未入库）和 pnpm 的说明，没有 `pnpm-lock.yaml` 入库——换机器重装出来的树无法与本地逐字对齐。详见 `AUDIT-FIXES.md` 的「依赖与 lockfile」。
2. **改完源码要 `pnpm build`**。插件以 link 方式装进 desktop profile，`src/` 的改动不会自动出现在运行中的插件里；`lib/` 里的产物才是真正被加载的东西。`npm pack` 会通过 `prepare` 自动构建，但日常开发不会。

## 一句话

一个 DSH 插件：把 Kaggle 竞赛全流程（下载 → 切分 → 基线 → LLM 迭代 →
融合 → 校验 → 提交 → 读榜分）交给 AI 全自动完成。装上有配置面板，
点一次初始化即可用。

## 现状

| 项 | 值 |
|---|---|
| 版本 | **0.3.0** |
| 提交 | 本地领先 `origin/main`（审计与自审修复均未 push；不写死数字，逐条看 `git log --oneline`） |
| tag | `v0.2.0`、`v0.3.0` |
| 仓库 | https://github.com/YuanNeoMax/dsh-yuan-kaggle-auto |
| TypeScript 测试 | **353 项**通过（31 文件） |
| 引擎 Python 测试 | **95 项**全绿（91 PASS + 4 SKIP） |
| 引擎模块 | 25 个 |
| CLI 子命令 | 23 个 |
| `kaggle_*` 工具 | 27 个 |
| 构建产物 | `lib/index.js` 116.41 kB / `lib/client.js` 56.03 kB，加 17 个 `.d.ts` |

四项验证命令（提交前必跑）：

```bash
pnpm typecheck && pnpm test && pnpm test:engine && pnpm build
```

## 目录

```
src/            宿主层（TS）—— 只做装配，不含 Kaggle 语义
  index.ts        插件入口、锁表、bridge
  config.ts       Config schema + resolveConfig（容错读）
  paths.ts        PACKAGE_ROOT / DSH_HOME / venv / workRoot
  python.ts       解释器探测、venv 生命周期、stamp、流式 spawn
  setup.ts        installEngine（建 venv）/ readStatus（体检）/ pipArgs
  runner.ts       引擎调用 + 三档输出解析
  tools.ts        27 个工具 + invoke + fromRun + 提交门 + planRounds
  installer.ts    一键装可选组件 + 逆序回滚
  routes.ts       10 条面板路由
  jobs.ts         作业日志环形缓冲
  client/         设置面板（React，无 emoji，图标手绘）
engine/         引擎层（Py）—— 唯一业务逻辑所在
  kauto/          25 个模块
  tests/          100 个测试脚本（95 项注册进 run_all_tests，其余是布局守卫与手动脚本）
  fixtures/       合成夹具（可入库）
  work/ data/     运行产物（不入库）
docs/ARCH.md    架构与维护指南（结构、坑、改动清单）
tests/          TS 测试（31 个文件）
```

## 已完成的能力（相对 0.1.0 的增量）

- **离线演练** `kauto smoke` / `kaggle_smoke` / 面板「跑通演练」：
  用包内夹具真跑 prepare→baseline→write-sub→validate，不联网不消耗配额
- **官方页面 → 可执行判据** `kaggle_rules`：评测页的行数/列数/允许列名/值域，
  进 `subcheck` 作为第二层校验
- **排行榜与奖牌线** `kaggle_leaderboard`：带 3 分钟缓存（17.59s → 1.81s）
- **截止门**：`submissionsDisabled=true` 硬拦；仅截止已过给 warning；
  `run` 链路已结束时跳过迭代但保留基线
- **提交双层门**：`requireConfirm` + `confirm:true` 缺一不可，
  `autoSubmit` 从不放宽
- **一键装 ego**：pnpm + profile 清单 + `loader.create` 热装，失败逆序回滚
- **离线进展洞察** `kaggle_insights` / `kauto insights <slug>`：只读 `work/<slug>/` 的本地产物，
  输出 `stage`、`blockers`、`stale_predictions` 与带 `{tool,args,why}` 的下一步建议；零联网、零写盘、零配额

## 已知未做（新会话可直接接手的待办）

### 1. `npm publish` 未执行

包已就绪（`npm pack` 415 文件 / 1.0 MB，内容经测试验证），但推公共注册表
不可逆，需用户明确同意。

```bash
cd D:\mumu\dsh-yuan-kaggle-auto
npm login && npm publish --access public
```

发布前需查证 `dsh-yuan-kaggle-auto` 名字未被占用
（0.1.0 时查过是空的，但已过很久）。

### 2. 真实比赛端到端未跑

当前 353 + 95 项测试覆盖的都是**离线可验证**的部分。真实提交会走到
测试替身覆盖不到的地方：上传代理、Google 存储、Kaggle 评分轮询。

建议用 `titanic`（每日 10 次配额）跑一遍：

```bash
kauto run titanic --rounds 0 --yes --wait   # 先不迭代，只验证提交闭环
```

**这消耗一次 Kaggle 提交配额，需用户点头。**

### 3. 面板「查排行」的 UX

现在要点「查询」才发请求。可以考虑输入框回车直接触发，
或在列表里记住上次查过的 slug。

## 这个仓库最容易踩的坑

按发生频率排序，详细解释在 `docs/ARCH.md` §6：

| 现象 | 真因 |
|---|---|
| 改了代码不生效 | `python -m` 把 cwd 放进 `sys.path[0]`，加载了别的 checkout 的引擎 |
| 装了依赖但仍报 ModuleNotFound | `findPython` 拿到了 PATH 上的裸 python，venv 里的那个才是对的 |
| 面板静默消失 | `cordis.patch.yml` 的 `name` 不等于 `package.json` 的 `name` |
| 夹具在别人机器上失效 | `meta.json` 存了绝对路径（已由 `load_work` 校正） |
| 测试污染真实数据 | `KAUTO_ROOT` 重定向失效（同上） |
| pip 挂在 PyPI | 系统代理破坏 TLS，需要 `--proxy ''` |
| Windows 上一键装失败 | `.cmd` 不能直接 spawn（需 `shell:true`），但加了 shell 又要防 `^` 被吃 |

## 接手建议

**先读什么**：`docs/ARCH.md` 的 §4（引擎侧改动清单）与 §5.1（四类静默失败）、
§6（坑）。这三节浓缩了 20 轮的全部教训。

**改代码前**：看一眼 `ARCH.md` §7「想加东西改哪里」的对照表，
避免在错误的层加逻辑。

**提交前**：四项验证全过。其中 `install-shape.test.ts` 与
`pack-contents.test.ts` 会真的 `npm pack` ——
它们验证的是**装成包之后**还对不对，那是仓库内测试看着全绿、
用户装上就坏那类问题的唯一防线。

**写测试时**：这个项目里出现过多次"测试能因错误的原因通过"。
新写断言后做一次破坏实验 —— 故意改坏被测逻辑，确认测试会红。
十九轮里有三次我误以为"测试无效"，实际是破坏得不够彻底。