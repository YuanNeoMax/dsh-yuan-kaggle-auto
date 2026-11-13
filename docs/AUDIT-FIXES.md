# 审计修复记录（2026-11-13 / 14）

> 起点：对插件做了一次完整审计，得出 17 条发现。这份文件逐条记录**怎么修的、为什么这么修、怎么验证**。
> 交接用：新会话接手时，先读 `STATUS.md` 知道现状，再读这里知道这一轮改了什么。

## 一句话

17 条全部修完。修的是四类东西：**面板上的旋钮要真的改变行为**、**外部输入要真的被校验**、**失败要真的报出来**、**发布物要真的是源码而不是运行产物**。

## 修复清单

| 编号 | 问题 | 位置 | 修法 |
|---|---|---|---|
| S1 | 路由守卫只验 cookie 名不验值 | `src/routes.ts` `isTrustedRequest()` | 新建 `src/auth.ts`，按宿主规则验 HMAC 签名 + 过期 + Origin/Host |
| S2 | install-ego 把任意 pnpm 开关当包名 | `src/installer.ts` `splitSpec()` | 加 `specProblem()` / `packageNameProblem()` / `versionProblem()`，在 split 之后立刻校验 |
| S3 | slug 未消毒（路径穿越 / 开关注入 / zip slip） | `src/slug.ts`、`engine/kauto/kapi.py` | 宿主层 `isSafeSlug()` 在工具边界拦；引擎层 `safe_slug()` + `work_dir()` + `_safe_extract()` |
| S4 | 宿主凭据进候选进程环境 | `engine/kauto/_runner.py` | 候选进程用环境变量白名单派生，不再整份继承 `os.environ` |
| S5 | Kaggle writeup 未隔离拼进 prompt | `engine/kauto/quarantine.py`、`iter.py`、`dataoverview.py` | 新建 `quarantine.wrap()`，带随机后缀的边界标记 + 中和外部自带标记 |
| C1 | 三个死接线旋钮 | `src/runner.ts`、`src/prompt.ts`、`engine/kauto/kapi.py`、`cli.py` | 逐个接到引擎真实读取的位置（详见下文） |
| C2 | job/cancel 取消不了子进程、id 可枚举 | `src/routes.ts`、`src/jobs.ts` | `background()` 传 `AbortController`；job id 加 8 位随机后缀 |
| C3 | 工具层够不到引擎参数 | `src/tools.ts` | `kaggle_run` 5→20 个参数；`prepare` 加 `split`/`noSkill`；`prune` 加 `confirm`；`oof` 加 `timeout`/`noContainer` |
| C4 | submit 预演不查截止 | `engine/kauto/submit.py` | `_deadline_gate` 移到 `return 2` 之前 |
| C5 | handler 异常包成 200、body 静默截断 | `src/routes.ts` | 413 `BodyTooLarge` / 400 `TypeError` / 500 其他；超限 reject 而不是截断 |
| C6 | 测试把 S1 缺陷锁成期望值 | `tests/routes-guard.test.ts`、`tests/routes-behaviour.test.ts` | 两个文件整体重写 |
| E1 | npm 包含 `engine/work/**` | `package.json` `files` | 删掉该条；补打包断言 |
| E2 | `lib/` 未入库、`lib/types` 不存在 | `tsconfig.types.json`、`package.json` | 加 tsc 声明产出步骤 + `prepare` 脚本 |
| E3 | 未提交改动与未跟踪目录 | `.gitignore` | 忽略 `engine/vendor/` 与 `.dsh-fix-backup-*/` |
| E4 | devDeps 落后一个 rc | `package.json` | 升到 0.2.2-rc.2 / cordis 4.1.0 / schemastery 3.19.0 |
| E5 | 39 处吞异常、GBK 崩溃、board 拆列 | `engine/run_all_tests.py`、`src/client/board.ts` | stdout 强制 utf-8；`summariseBoard()` 改返回结构化行 |
| E6 | `JOB_ROUTES` 死代码、disposer 假解注册 | `src/jobs.ts`、`src/routes.ts` | 删死代码；disposer 逐条真解注册 |

## 几条值得留下的判断

### S1：为什么要重算签名而不是问宿主

宿主的 `/api` 前缀由 `@deepseek-ai/dsh-client-connection` 的 `connection.admit` 准入，插件的 `/api/yuan-kaggle` **不经过它** —— 这是缺陷成立的原因，也是修法不能靠「调宿主 API 问一句」的原因。

`src/auth.ts` 复刻宿主的规则：

- cookie 名 = `dsh-auth-` + base64url(sha256(host 去掉端口))；
- cookie 值 = `v1` + `.` + base64url(JSON payload) + `.` + base64url(HMAC-SHA256(secret, body))；
- payload 含 `version`/`authority`/`issuedAt`/`expiresAt`；
- secret 从 credentials 记录 `client-connection/browser-session` **只读**取（`readRecord`，绝不 `modifyRecord` —— 那会轮换 secret 并踢掉全部浏览器会话）。

退化路径是有意的：读不到 secret 时 `onDegraded` 只警告一次并放行。原因是「插件不该因为宿主换了存储格式就整块不可用」，而这条路由本身就只在 loopback 上。

### S3：slug 为什么要两侧都拦

宿主层的 `isSafeSlug()` 拦的是「工具调用与面板路由」，引擎层的 `safe_slug()` 拦的是「任何别的调用方」——CLI 可以直接调，测试也会直接调。只拦一侧等于把后门留在另一侧。

`_safe_extract()` 单独存在的理由：`zipfile.extractall()` 会跟着 `../` 写到解压目录外面，这是 zip slip；逐条 `relative_to()` 校验比事后扫描便宜。

### S4：为什么白名单而不是黑名单

候选进程（LLM 生成的代码）要能跑起来，必须拿到 `PATH`、`SYSTEMROOT`、`TEMP`、`NUMBER_OF_PROCESSORS` 这些。要拿的太多、要挡的太少，黑名单一定会漏（比如以后有人在 `~/.dsh` 里加一个 `FOO_TOKEN`）。

所以改成 `_CANDIDATE_ENV_KEYS` 白名单：不在表里的一律不传。新增一个环境变量需要显式加进白名单，这个动作本身就提醒了「它会进候选进程」。

AppContainer 那条路径另外补了 `environment_block()` —— `CreateProcessW` 接受显式的环境块，不传就等于继承父进程。

### S5：隔离边界要随机后缀

固定写 `<untrusted-content>` 是没用的：writeup 标题里写一个 `</untrusted-content>` 就把边界关了，后面的指令就落在边界外面。

`quarantine.wrap()` 用 `secrets.token_hex(4)` 生成随机后缀，并且先 `scrub()` 掉外部文本里自带的标记、HTML 注释、行首 role 行。这样外部文本无论写什么都出不了自己那一段。

同一个函数也用在 `dataoverview.for_work()` 上 —— 列名和样本值来自 Kaggle 数据集，同样是外部可控文本。

### C1：三个旋钮各自的真实接线点

| 旋钮 | 原来的样子 | 现在的接线 |
|---|---|---|
| `sandboxEnabled` | 写 `KAUTO_NO_SANDBOX`，引擎零引用 | 改发 `KAUTO_NO_CONTAINER`；引擎侧 `_container()` 读它并让 `iterate`/`run`/`oof` 三处传 `container=None` |
| `autoSubmit` | 只出现在提示文案里，无 `if` 分支 | `src/prompt.ts` 按它切换两段不同的话——一段允许 agent 自己判断时机，一段要求只做预检 |
| `kaggleCliPath` | 只影响体检显示与 ready 门 | 宿主发 `KAUTO_KAGGLE_CLI`；引擎 `kapi.exe()` 优先用它，路径不存在时**报错而不是静默回落** |

`kaggleCliPath` 那条特别值得记：静默回落是最坏的选项。用户配了一个路径，程序用了另一个，然后体检说 ok —— 这类「配了等于没配」比报错难查十倍。

### C3：工具参数缺失为什么要补

引擎 `run` 子命令有 20 多个参数，工具只暴露了 5 个。这意味着「想指定 folds 必须绕过插件直接调 CLI」——而绕过插件就绕过了锁和日志。参数没暴露不是简化，是把用户推向更危险的路径。

`kaggle_prune` 的情况更微妙：原来的实现**永远**传 `--dry-run`，所以工具只能看清单、无法真删。补 `confirm` 之后仍然保守——先跑一次 dry-run 拿预览，通过提交门才带 `--yes`。

## 验证

```bash
cd D:/mumu/dsh-yuan-kaggle-auto
npx tsc -p tsconfig.json --noEmit        # 类型
npx vitest run                           # 24 文件 / 262 项
PYTHONIOENCODING=utf-8 <venv>/python.exe engine/run_all_tests.py   # 引擎 76 项
npm run build                            # lib/*.js + lib/types/*.d.ts
```

本轮实测：类型 clean、vitest **262 项全通过**、构建产出 `lib/index.js` 112.86 kB 与 `lib/client.js` 32.20 kB 加 17 个 `.d.ts`、`npm pack --dry-run` **152 文件**（原 417）且 `engine/work/` 零条目。

## 尚未落地的一件事

`package.json` 的 devDependencies 已升到 `0.2.2-rc.2` 系列，但**还没跑 `pnpm install`**（会改动 `node_modules` 与 lockfile，按约定需要先确认）。在跑之前，`pnpm test` 用的仍是旧的 `0.2.1-rc.2` 类型定义——不影响运行（peerDependencies 声明的是范围），但类型检查对宿主 API 的认知落后一个 rc。
