/**
 * src/tools.ts — the model-visible surface: `kaggle_*` tools.
 *
 * Design rules that matter more than the individual wrappers:
 *
 *   - One shape for every result: `{ ok, ... }`. The model can branch on `ok`
 *     without remembering 23 different error formats.
 *   - Every wrapper is a thin translation of `kargv` into the engine's CLI.
 *     No business logic lives here (it is in engine/kauto), so the Python tests
 *     and the tool surface cannot drift apart.
 *   - Submission is gated twice and neither gate can be bypassed from here.
 *   - A missing optional component (ego, skill bridge) degrades to advice, never
 *     to an exception.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Settings } from './config.ts'
import type { ResolvedPaths } from './paths.ts'
import { runEngine, type RunResult } from './runner.ts'
import type { HostModelSelection } from './host-model.ts'
import { NODE_HINT, SLUG_HINT, isSafeNode, isSafeSlug } from './slug.ts'

export interface ToolDeps {
  settings: () => Settings
  paths: () => ResolvedPaths
  python: () => Promise<{ ok: true; python: string } | { ok: false; reason: string; hint: string }>
  /** Host subprocess service, when the host exposes one. */
  subprocess?: undefined | { spawn: Parameters<typeof runEngine>[1]['subprocess'] extends infer T ? T extends { spawn: infer S } ? S : never : never }
  /** Optional ego tool presence, for the assistance hint. */
  egoAvailable: () => boolean
  /** Live input-box model from the host, read fresh on every engine call. */
  hostModel?: (() => HostModelSelection | undefined) | undefined
  /** Serialises engine calls that share one slug. */
  acquire: (key: string) => Promise<() => void>
  /** Builds the venv. Absent on hosts that only register tools (no install path). */
  setup?: (force?: boolean) => Promise<unknown>
  /** Appends a line to the active job log, when the caller is a job. */
  onLine?: (line: { stream: 'stdout' | 'stderr'; text: string }) => void
}

/** What a tool returns. `ok:false` always carries `error`. */
export interface ToolResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}

const TOOL_TIMEOUT_MS = 30 * 60 * 1000

const FAIL_HINT = '先点「初始化环境」，或调用 kaggle_setup。'

function result(payload: ToolResult): ToolResult {
  return payload
}

/**
 * Drop keys whose value is `undefined`.
 *
 * DSH validates every tool result against "lossless JSON": a property present
 * with the value `undefined` is rejected outright
 * (`tool "kaggle_doctor" returned invalid output: value is not lossless JSON`),
 * even though `JSON.stringify` would simply omit it. `fromRun` writes optional
 * fields as `x.trim() || undefined`, so every failed run carried one — the
 * whole tool reply was discarded and the model saw a harness error instead of
 * the engine's diagnosis.
 *
 * Applied at the `make()` boundary so all 26 tools are covered, including the
 * paths that assemble their payload by hand.
 */
function stripUndefined<T>(value: T): T {
  // `map` keeps the length, so an `undefined` ELEMENT survived it — and a hole in
  // an array is exactly as fatal to the lossless-JSON check as an undefined
  // property (the whole reply is discarded). Filter at the element level.
  if (Array.isArray(value)) {
    return value.filter((entry) => entry !== undefined).map(stripUndefined) as unknown as T
  }
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined) continue
    out[key] = stripUndefined(entry)
  }
  return out as unknown as T
}

/**
 * Uniform translation of an engine run into a tool result.
 *
 * ## 失败时也必须保留结构化输出
 *
 * 引擎在失败路径上**同样**打印 JSON —— `kauto run` 即使某一步失败，
 * 也会输出 `{"steps": [...]}`，其中每一步都带 `ok` / `error`。
 * 实测（用一个不存在的 slug 跑 `run`）：
 *
 *     {"steps": [{"step": "prepare", "ok": false,
 *                 "error": "这场比赛的规则还没接受…"}]}
 *
 * 早先这里在 `ok: false` 时只截 stderr 尾部，把整个 JSON 丢掉了。
 * 后果是模型看一段人读的文本，拿不到"哪一步失败、失败原因是什么"这个
 * 唯一的可分支信息 —— 而这正是它决定下一步该做什么的依据。
 *
 * 现在两种结局都先展开引擎返回的对象，再叠加错误字段。
 * `error` 用引擎的 `run.error`（它已经从 stderr 提炼过），
 * 但若引擎给了结构化 steps，就不必让模型去解析自由文本。
 */
export function fromRun(run: RunResult, extra: Record<string, unknown> = {}): ToolResult {
  const value = run.value
  const structured =
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined

  // ok 写在展开之后：引擎的 JSON 里也有一个 ok（`run` 现在会带），
  // 谁在后面谁赢。判定成功与否的唯一依据是退出码，所以由退出码决定的
  // ok 必须最后写，否则 exit 2 + {"ok": true} 这种组合会翻成成功。
  if (run.ok) {
    if (structured) return { ...structured, ...extra, ok: true }
    return { ok: true, stdout: run.stdout.trim() || undefined, value: value === undefined ? undefined : value, ...extra }
  }

  return {
    error: run.error ?? 'engine 调用失败',
    exitCode: run.exitCode,
    stderr: run.stderr.trim().slice(0, 1200) || undefined,
    stdout: run.stdout.trim().slice(-400) || undefined,
    // Engine-provided structure wins over raw text: `steps` says which stage
    // failed, `stderr` only says something broke.
    ...(structured ?? {}),
    ok: false,
    ...extra,
  }
}

export interface InvokeOptions {
  /** Lock key; defaults to the slug when one is present. */
  lock?: string
  /** Ceiling in ms; 0 disables (iterate can legitimately run long). */
  timeoutMs?: number
}

/**
 * Run the engine with the preconditions every tool shares:
 *   ready python → (optional) per-slug lock → spawn → parse.
 *
 * The lock is per slug because two `kaggle_iterate` calls on the same
 * competition would write into the same `work/<slug>` tree and corrupt each
 * other's `best_*` artifacts. Different slugs run concurrently, which is what
 * lets one agent babysit two competitions.
 */
export async function invoke(
  deps: ToolDeps,
  command: string[],
  options: InvokeOptions = {},
): Promise<ToolResult> {
  const found = await deps.python()
  if (!found.ok) {
    return result({
      ok: false,
      error: `${found.reason}\n${found.hint}\n${FAIL_HINT}`,
      needsSetup: true,
    })
  }
  const slug = command.find((arg, index) => index === 1 && !arg.startsWith('-')) ?? ''
  const lockKey = options.lock ?? (slug ? `slug:${slug}` : '')
  const release = lockKey ? await deps.acquire(lockKey) : () => {}
  try {
    const run = await runEngine(command, {
      python: found.python,
      paths: deps.paths(),
      settings: deps.settings(),
      subprocess: deps.subprocess,
      hostModel: deps.hostModel,
    }, {
      timeoutMs: options.timeoutMs ?? TOOL_TIMEOUT_MS,
      onLine: deps.onLine,
    })
    return fromRun(run, { command: command.join(' ') })
  } finally {
    release()
  }
}

// ── rounds budget ───────────────────────────────────────────────────────────

export interface RoundsPlan {
  /** The value actually passed to the engine. */
  effective: number
  /** What the caller asked for, when it differed. */
  requested?: number
  /** Set when the request was clamped; explains it in the caller's terms. */
  note?: string
}

/**
 * Resolve `rounds` against the configured ceiling.
 *
 * The clamping itself is correct — `maxRounds` exists so a model cannot burn an
 * hour of local compute by asking for 50 rounds. What was wrong is that the
 * clamp was **silent**: the engine ran 4 rounds, the caller asked for 10, and
 * nothing in the reply said so. A model that believes it iterated 10 times will
 * draw conclusions from evidence it never collected.
 *
 * So the caller gets `effective` plus a `note` naming both numbers, and the
 * tools attach that to their result.
 *
 * `min` is 0 for `run` (rounds=0 legitimately means "baseline only, skip
 * iteration") and 1 for `iterate` (zero rounds there would be a no-op call).
 */
export function planRounds(settings: Settings, args: { rounds?: unknown }, min: number): RoundsPlan {
  const ceiling = Math.max(min, settings.maxRounds)
  const raw = args.rounds
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return { effective: ceiling }
  }
  const wanted = Math.round(raw)
  const effective = Math.min(ceiling, Math.max(min, wanted))
  if (effective === wanted) return { effective, requested: wanted }
  if (wanted > ceiling) {
    return {
      effective,
      requested: wanted,
      note: `请求 ${wanted} 轮，但配置上限是 ${ceiling} 轮，实际只跑 ${effective} 轮。` +
        `要更多轮请先在设置里调高「迭代轮数上限」。`,
    }
  }
  return {
    effective,
    requested: wanted,
    note: `请求 ${wanted} 轮，低于允许的最小值 ${min}，实际按 ${effective} 轮执行。`,
  }
}

// ── submission gate ─────────────────────────────────────────────────────────

export interface SubmitGate {
  /** Arguments actually appended to the CLI. */
  argv: string[]
  /** True when `--yes` was appended, i.e. the engine will really submit. */
  willSubmit: boolean
  /** Why `--yes` was withheld, when it was. */
  withheldReason?: string
}

/**
 * The one place that decides whether a submission is real.
 *
 * Both conditions are required: the caller passed `confirm: true` AND the
 * plugin's `requireConfirm` is on. Turning `autoSubmit` on does NOT relax this
 * — it only means the agent may *decide* to submit, not that confirmation
 * becomes optional. A user who turns `requireConfirm` off has said "I have
 * seen the file, go ahead", so `confirm` alone then suffices.
 */
export function submitGate(settings: Settings, args: { confirm?: unknown }): SubmitGate {
  const confirmed = args.confirm === true
  if (settings.requireConfirm && !confirmed) {
    return {
      argv: [],
      willSubmit: false,
      withheldReason:
        '提交需要显式确认。请确认工作目录里的 submission.csv 与本次方案一致，' +
        '然后带 confirm: true 再次调用；否则只返回将提交的摘要。',
    }
  }
  if (!settings.requireConfirm && !confirmed) {
    // Even with the guard off, a bare call must not silently consume a slot:
    // the engine's own --yes is what spends it, so leave it out and report.
    return {
      argv: [],
      willSubmit: false,
      withheldReason:
        '已关闭「提交前确认」，但本次调用没有带 confirm: true。' +
        '为避免误消耗提交配额，仍然只做预检；确认后带 confirm: true 即可真正提交。',
    }
  }
  return { argv: ['--yes'], willSubmit: true }
}

/**
 * Exit 4 is the engine's deadline gate. Both `submit` and `run --yes` can hit
 * it: the competition no longer accepts submissions. Without one shared shape
 * the `run` path reports a generic failure and sends the model into a pointless
 * retrain loop. Keep the wording here so the two paths cannot drift apart.
 */
function closedCompetitionResult(run: ToolResult, slug: string): ToolResult {
  return {
    ok: false,
    submitted: false,
    reason: 'competition_closed',
    error: run.error,
    advice:
      '这个比赛已不再接受提交。不要去改文件或重训 —— 那不会改变结果。' +
      '换一个仍在进行的比赛，或查看：' +
      `https://www.kaggle.com/competitions/${slug}/leaderboard`,
  }
}

// ── ego assistance ──────────────────────────────────────────────────────────

/**
 * The browser hint attached to results that may need a human-in-the-loop step.
 *
 * Measured fact: Kaggle's submit call joins the competition on its own, so a
 * browser is never *required*. It is only useful when a competition insists on
 * an on-site acceptance that the API refuses — so the hint is advice, and it
 * names the concrete tool calls rather than saying "use a browser".
 */
function browserHint(deps: ToolDeps, url: string | undefined): string | undefined {
  const settings = deps.settings()
  if (!settings.egoAssist) return undefined
  const target = url ?? 'https://www.kaggle.com/competitions'
  if (!deps.egoAvailable()) {
    return `若页面要求人工确认，请自行打开：${target}`
  }
  return `若 API 返回 403 要求接受规则，用 ego_navigate 打开 ${target}，用 ego_click 点「Join Competition」后重试。`
}

// ── registration ───────────────────────────────────────────────────────────

const commonOutput = {
  type: 'object',
  additionalProperties: true,
  properties: { ok: { type: 'boolean', required: true } },
} as const

/** Render the canonical value as one text block; the model reads JSON. */
const textRender = (
  _args: Record<string, unknown>,
  value: unknown,
): Array<{ type: 'text'; text: string }> => [
  {
    type: 'text',
    text:
      value !== null && typeof value === 'object' && typeof (value as { ok?: unknown }).ok === 'boolean'
        ? JSON.stringify(value, null, 2)
        : String(value),
  },
]

type Reg = (tool: unknown) => void

/** Register every `kaggle_*` tool. */
export function registerTools(reg: Reg, deps: ToolDeps): void {
  /**
   * Reject a malformed slug before it becomes argv.
   *
   * The slug is the second word of the command line, so a value starting with
   * `-` is parsed by argparse as a switch rather than as a competition:
   * `kaggle_info({slug: '--help'})` used to print the CLI's help and return
   * `ok:true`. It is also joined onto the data directory by the engine, so
   * `../..` escapes the work root. Both are caught here, where the parameter
   * still has a name and the error can be a sentence.
   */
  const slugRejection = (
    parameters: Record<string, unknown>,
    args: Record<string, unknown>,
  ): ToolResult | undefined => {
    if (!('slug' in parameters)) return undefined
    const raw = args.slug
    if (typeof raw !== 'string' || raw === '') return undefined
    if (isSafeSlug(raw)) return undefined
    return result({ ok: false, error: SLUG_HINT, slug: raw })
  }

  /**
   * Same idea for the archived-node id: `kaggle_restore` and `kaggle_oof` pass
   * it to `archive/<id>`, and `oof` executes the `candidate.py` it finds there,
   * so `../../x` is both a write outside the work tree and a code-execution
   * path. Caught here so the sentence names the grammar instead of surfacing
   * an engine exit code.
   */
  const nodeRejection = (args: Record<string, unknown>): ToolResult | undefined => {
    const raw = args.node
    if (typeof raw !== 'string' || raw === '') return undefined
    if (isSafeNode(raw)) return undefined
    return result({ ok: false, error: NODE_HINT, node: raw })
  }

  const make = (options: {
    name: string
    description: string
    parameters: Record<string, unknown>
    run: (args: Record<string, unknown>) => Promise<ToolResult>
  }): void => {
    // The parameter spec is built at runtime from plain objects; the tool
    // factory wants literal-typed schema nodes for argument inference. We keep
    // our own authoring shape (easy to read, one `required` flag per field) and
    // assert at the boundary — inference buys nothing here because every
    // handler takes `Record<string, unknown>` anyway.
    const definition = defineTool({
      name: options.name,
      description: options.description,
      parameters: options.parameters,
      output: { schema: commonOutput, render: textRender },
      timeoutMs: TOOL_TIMEOUT_MS,
      execute: async (args: Record<string, unknown>) => {
        const rejected = slugRejection(options.parameters, args) ?? nodeRejection(args)
        if (rejected) return stripUndefined(rejected)
        return stripUndefined(await options.run(args))
      },
    } as never)
    reg(definition)
  }

  const slugParam = {
    slug: { type: 'string', required: true, description: 'Competition slug, e.g. "titanic".' },
    space: undefined,
  }

  make({
    name: 'kaggle_help',
    description:
      'kauto 工具索引：这条流水线的六个阶段、最短路径、以及每个工具的用途。不确定下一步做什么时先调它。',
    parameters: {
      topic: { type: 'string', description: "Optional: 'pipeline' | 'tools' | 'submit' | 'trouble'." },
    },
    run: async (args) => result(helpPayload(typeof args.topic === 'string' ? args.topic : '')),
  })

  make({
    name: 'kaggle_doctor',
    description:
      '环境体检：Python、引擎 venv、依赖、Kaggle 凭据、Kaggle CLI、LLM 通道、ego 浏览器。返回逐项状态与修复建议。',
    parameters: {},
    run: async () => {
      const run = await invoke(deps, ['doctor'])
      if (!run.ok) return run
      return result({ ok: true, ...(run as Record<string, unknown>), env: await deps.python() })
    },
  })

  make({
    name: 'kaggle_setup',
    description:
      '初始化引擎环境（幂等）：创建 venv 并安装 pandas/numpy/scikit-learn/lightgbm/kaggle。首次约数分钟，之后命中标记即秒回。',
    parameters: {
      force: { type: 'boolean', description: 'Rebuild even when the stamp matches.' },
    },
    run: async (args) => {
      // Setup does NOT go through the engine: it creates the venv the engine
      // will later run in, so there is no interpreter to call yet. The host
      // half owns the install and hands back the same outcome the panel route
      // reports, so an agent-driven setup and a panel click behave identically.
      if (!deps.setup) {
        return result({
          ok: false,
          error: '宿主未提供初始化能力，请在设置面板点「初始化环境」',
          needsSetup: true,
        })
      }
      const outcome = await deps.setup(args.force === true)
      const record = outcome as {
        ok?: boolean
        reused?: boolean
        python?: string
        pythonVersion?: string
        steps?: Array<{ step: string; ok: boolean; detail?: string }>
        error?: string
        tail?: string
      }
      if (!record.ok) {
        return result({
          ok: false,
          error: record.error ?? '初始化失败',
          steps: record.steps,
          tail: record.tail?.slice(0, 3000),
          hint: record.tail?.includes('proxy') || record.tail?.includes('SSL')
            ? 'pip 访问 PyPI 失败：本机系统代理会破坏 TLS，插件已默认加 `--proxy ""`；若仍失败，检查网络或设置「上传代理」。'
            : '看 tail 里的 pip 输出定位具体包。',
        })
      }
      return result({
        ok: true,
        python: record.python,
        pythonVersion: record.pythonVersion,
        reused: record.reused === true,
        steps: record.steps,
        note: record.reused
          ? '环境已是最新（命中标记，未重新安装）'
          : '环境就绪，可以开始跑比赛了',
      })
    },
  })

  make({
    name: 'kaggle_smoke',
    description:
      '离线演练：用内置夹具真实跑一遍 prepare→baseline→write-sub→validate。不联网、不提交、不消耗 Kaggle 配额。第一次用之前先跑它，确认这条管线在这台机器上确实通。',
    parameters: {
      keep: { type: 'boolean', description: '保留演练产物（默认跑完删除）。' },
    },
    run: async (args) => {
      const argv = ['smoke']
      if (args.keep === true) argv.push('--keep')
      // A dedicated lock key: smoke uses a temp root, so it must not queue
      // behind a long real run on some other slug, but two smokes at once
      // would still fight over the same temp-dir naming.
      return invoke(deps, argv, { lock: 'smoke', timeoutMs: 15 * 60 * 1000 })
    },
  })

  make({
    name: 'kaggle_connect',
    description:
      '检查/说明如何接入 Kaggle 与 LLM。kaggle 侧只读探测凭据；llm 侧探测可用通道。不改动任何凭据。',
    parameters: {
      target: { type: 'string', description: "'kaggle' | 'llm' | 'both' (default both)." },
    },
    run: async (args) => {
      const target = typeof args.target === 'string' ? args.target : 'both'
      const run = await invoke(deps, ['doctor'])
      if (!run.ok) return run
      const value = run as Record<string, unknown>
      const kaggle = value.kaggle_credentials as Record<string, unknown> | undefined
      const llm = value.llm as Record<string, unknown> | undefined
      const payload: ToolResult = { ok: true, asked: target }
      if (target === 'kaggle' || target === 'both') {
        payload.kaggle = kaggle ?? { ok: false }
        if (!kaggle?.ok) {
          payload.kaggleHint =
            '在 Kaggle 账号 Settings → API 生成 Token，存到 ~/.kaggle/access_token，或执行 `kaggle auth login`。'
        }
      }
      if (target === 'llm' || target === 'both') {
        payload.llm = llm ?? { ok: false }
        // doctor 报的键是 usable（llm_info 里没有 ready）——
        // 判 ready 会让这条提示恒出现，包括 LLM 明明可用的时候。
        if (llm?.usable !== true) {
          payload.llmHint =
            '迭代需要 LLM。默认会自动复用 DSH 已配置的通道；也可在设置里填 base URL / model / key。' +
            'baseline、write-sub、submit 不依赖 LLM，可以先跑。'
        }
      }
      return result(payload)
    },
  })

  make({
    name: 'kaggle_list',
    description: '列出可参赛的 Kaggle 比赛（公开列表，不需要凭据）。按关键词过滤。',
    parameters: {
      search: { type: 'string', description: 'Keyword, e.g. "playground" or "tabular".' },
      limit: { type: 'number', description: 'Max rows (default 20).' },
    },
    run: async (args) => {
      const argv = ['list', '--format', 'json']
      if (typeof args.search === 'string' && args.search.trim()) argv.push('--search', args.search.trim())
      if (typeof args.limit === 'number' && Number.isFinite(args.limit)) argv.push('--limit', String(Math.round(args.limit)))
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_info',
    description:
      '比赛事实：标题、官方指标、每日提交限额、截止时间、是否 notebook-only。决定用 accuracy 还是 logloss 就靠它。',
    parameters: { slug: slugParam.slug },
    run: async (args) => invoke(deps, ['info', String(args.slug ?? '')])
  })

  make({
    name: 'kaggle_status',
    description: '自己在这场比赛里的状态：今日剩余提交次数、历次提交与得分、最好公开分。',
    parameters: {
      slug: slugParam.slug,
      limit: { type: 'number', description: 'How many recent submissions to include (default 5).' },
    },
    run: async (args) => {
      const argv = ['status', String(args.slug ?? '')]
      if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
        argv.push('--limit', String(Math.round(args.limit)))
      }
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_prepare',
    description:
      '下载比赛数据并切分训练/验证集，推断 schema（id 列、标签列、任务类型、切分策略）。产物落在工作目录的 work/<slug>/。',
    parameters: {
      slug: slugParam.slug,
      // The engine has no `--force`: re-preparing is driven by whether the data
      // is already there, and an explicit local directory replaces the download
      // entirely. Advertising `force` here meant every call with it failed with
      // `unrecognized arguments` — the parameter simply did not exist.
      local: {
        type: 'string',
        description: '用本地目录代替 Kaggle 下载（离线演练 / 已手工下好数据时）。',
      },
      validFrac: {
        type: 'number',
        description: '验证集比例（默认 0.2）。',
      },
      seed: { type: 'number', description: '切分随机种子（默认 42）。' },
      // The splitter's strategy was reachable only from the CLI, so a dataset
      // with a group column (patient, customer, session) could not be split by
      // group from the model's side — the one case where random splitting
      // silently leaks. Same for --no-skill, which is how a run opts out of the
      // skill bridge entirely.
      split: {
        type: 'string',
        description: "切分策略：'time' | 'group' | 'stratified' | 'random'（默认按 schema 推断）。",
      },
      noSkill: { type: 'boolean', description: '不用 skill 桥接（纯 kaggle CLI 路径）。' },
    },
    run: async (args) => {
      const argv = ['prepare', String(args.slug ?? '')]
      if (typeof args.local === 'string' && args.local.trim()) argv.push('--local', args.local.trim())
      if (typeof args.validFrac === 'number' && Number.isFinite(args.validFrac)) {
        argv.push('--valid-frac', String(args.validFrac))
      }
      if (typeof args.seed === 'number' && Number.isFinite(args.seed)) {
        argv.push('--seed', String(Math.round(args.seed)))
      }
      if (typeof args.split === 'string' && args.split.trim()) argv.push('--split', args.split.trim())
      if (args.noSkill === true) argv.push('--no-skill')
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_baseline',
    description:
      'LightGBM 基线 + K 折交叉验证。产出 CV 分数、特征集指纹与列体检报告，是后续所有改进的参照点。大比赛可能要几分钟。',
    parameters: {
      slug: slugParam.slug,
      folds: { type: 'number', description: 'CV folds (default 5).' },
      seed: { type: 'number', description: 'Random seed (default 42).' },
    },
    run: async (args) => {
      const argv = ['baseline', String(args.slug ?? '')]
      if (typeof args.folds === 'number' && Number.isFinite(args.folds)) argv.push('--folds', String(Math.round(args.folds)))
      if (typeof args.seed === 'number' && Number.isFinite(args.seed)) argv.push('--seed', String(Math.round(args.seed)))
      return invoke(deps, argv, { timeoutMs: 0 })
    },
  })

  make({
    name: 'kaggle_iterate',
    description:
      'LLM 树搜索迭代特征工程：生成候选方案、跑本地 CV、按分数择优。需要 LLM 通道；单轮 3–5 分钟。不消耗 Kaggle 提交次数。',
    parameters: {
      slug: slugParam.slug,
      rounds: { type: 'number', description: 'Iteration rounds.' },
      parallel: { type: 'number', description: 'Concurrent candidates (default 1).' },
      foldsForOof: { type: 'number', description: 'Extra OOF folds per kept node (0 = skip).' },
    },
    run: async (args) => {
      const settings = deps.settings()
      const argv = ['iterate', String(args.slug ?? '')]
      const plan = planRounds(settings, args, 1)
      argv.push('--rounds', String(plan.effective))
      if (typeof args.parallel === 'number' && Number.isFinite(args.parallel)) {
        argv.push('--parallel', String(Math.max(1, Math.round(args.parallel))))
      }
      if (typeof args.foldsForOof === 'number' && Number.isFinite(args.foldsForOof)) {
        argv.push('--folds-for-oof', String(Math.max(0, Math.round(args.foldsForOof))))
      }
      const run = await invoke(deps, argv, { timeoutMs: 0 })
      // Attach the clamp so a truncated run is never mistaken for a full one.
      return plan.note ? result({ ...run, rounds: plan, roundsNote: plan.note }) : run
    },
  })

  make({
    name: 'kaggle_write_sub',
    description:
      '生成 submission.csv。预测与当前特征集不一致时会拒绝复用旧预测并自动全量重训，避免提交与 CV 脱节的文件。',
    parameters: { slug: slugParam.slug },
    run: async (args) => invoke(deps, ['write-sub', String(args.slug ?? '')], { timeoutMs: 0 })
  })

  make({
    name: 'kaggle_leaderboard',
    description:
      '排行榜：榜首、我的名次、奖牌线。这是判断"还值不值得继续迭代"的唯一依据 —— 差 0.0005 值得再跑一轮，差 0.05 不如换方向。需要 Kaggle 凭据。',
    parameters: {
      slug: slugParam.slug,
      top: { type: 'number', description: 'How many top rows to include (default 10).' },
      refresh: {
        type: 'boolean',
        description: '跳过缓存重新拉取。刚提交完想看新名次时用；平时不必（单次约 16 秒）。',
      },
    },
    run: async (args) => {
      const argv = ['leaderboard', String(args.slug ?? '')]
      if (typeof args.top === 'number' && Number.isFinite(args.top)) {
        argv.push('--top', String(Math.round(args.top)))
      }
      // Measured 15.7 s uncached, 1.8 s cached. Submitting changes the rank, so
      // a caller that just submitted needs a bypass; everything else should get
      // the fast path by default.
      if (args.refresh === true) argv.push('--refresh')
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_rules',
    description:
      '读取比赛的官方页面（默认评测页）并把其中的硬约束变成可执行判据：行数、列数、允许的列名、取值范围。写提交文件前先查它，能少一次返工。公开页面不需要凭据。',
    parameters: {
      slug: slugParam.slug,
      page: {
        type: 'string',
        description: "Page name: 'evaluation' (default) | 'rules' | 'data-description'.",
      },
      text: {
        type: 'boolean',
        description: 'Also return the page text itself (default false).',
      },
    },
    run: async (args) => {
      const argv = ['rules', String(args.slug ?? '')]
      if (typeof args.page === 'string' && args.page.trim()) argv.push('--page', args.page.trim())
      if (args.text === true) argv.push('--format', 'text')
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_validate',
    description: '形状校验：列名、行数、id 是否与 sample_submission 完全一致。不评分，但能挡住会白烧配额的错文件。',
    parameters: { slug: slugParam.slug },
    run: async (args) => invoke(deps, ['validate', String(args.slug ?? '')])
  })

  make({
    name: 'kaggle_submit',
    description:
      '把 submission.csv 提交到 Kaggle。默认需要 confirm: true 才真正提交，否则只返回将提交的摘要。会消耗一次当日提交配额。',
    parameters: {
      slug: slugParam.slug,
      message: { type: 'string', description: 'Submission description shown on Kaggle.' },
      confirm: { type: 'boolean', description: 'Set true to actually submit.' },
      expect: { type: 'number', description: 'Expected score, recorded in the receipt.' },
    },
    run: async (args) => {
      const settings = deps.settings()
      const gate = submitGate(settings, { confirm: args.confirm })
      const slug = String(args.slug ?? '')
      if (!gate.willSubmit) {
        const pre = await invoke(deps, ['validate', slug])
        return result({
          ok: true,
          submitted: false,
          reason: gate.withheldReason,
          precheck: pre,
          hint: browserHint(deps, `https://www.kaggle.com/competitions/${slug}`),
        })
      }
      const argv = ['submit', slug]
      if (typeof args.message === 'string' && args.message.trim()) argv.push('--message', args.message.trim())
      if (typeof args.expect === 'number' && Number.isFinite(args.expect)) argv.push('--expect', String(args.expect))
      argv.push(...gate.argv)
      const run = await invoke(deps, argv, { timeoutMs: 0 })
      if (run.ok) {
        // A submission changes the leaderboard, so any cached board for this
        // slug is now wrong. Best-effort refresh: a failure here must not turn a
        // successful submission into a reported failure.
        void invoke(deps, ['leaderboard', slug, '--refresh'], { lock: `slug:${slug}`, timeoutMs: 60_000 })
          .catch(() => undefined)
        return result({
          ...run,
          leaderboardCacheInvalidated: true,
        })
      }
      // Exit 4 is the engine's deadline gate: the competition no longer accepts
      // submissions. Say that plainly, because the generic failure text reads
      // like "your file is wrong" and sends people into a pointless retrain loop.
      if (typeof run.exitCode === 'number' && run.exitCode === 4) {
        return result(closedCompetitionResult(run, slug))
      }
      return result({
        ...run,
        hint: browserHint(deps, `https://www.kaggle.com/competitions/${slug}/rules`),
      })
    },
  })

  make({
    name: 'kaggle_receipt',
    description:
      '读（或刷新）提交回执：这次提交的 public / private 分数、状态与溯源。已有回执时秒回；refresh: true 才重新轮询（最长等 waitTimeout 秒）。',
    parameters: {
      slug: slugParam.slug,
      refresh: { type: 'boolean', description: 'Re-poll Kaggle instead of reading the stored receipt.' },
      // The engine's own default is 900 s, not the 120 s this description used
      // to claim — a 7.5× understatement that made "wait at most two minutes"
      // read like a promise. Say the real number, and cap the spawn so a stuck
      // poll cannot hang the tool call indefinitely.
      waitTimeout: {
        type: 'number',
        description: '重新轮询时的等待上限（秒）。引擎默认 900；设更小的值可快速放弃。',
      },
    },
    run: async (args) => {
      const argv = ['receipt', String(args.slug ?? '')]
      if (args.refresh === true) argv.push('--refresh')
      const wait = typeof args.waitTimeout === 'number' && Number.isFinite(args.waitTimeout)
        ? Math.max(10, Math.round(args.waitTimeout))
        : undefined
      if (wait !== undefined) argv.push('--wait-timeout', String(wait))
      // Keep the spawn alive past the engine's own ceiling so the engine owns
      // the timeout decision (it can still write a receipt for a partially
      // observed submission). Without a spawn ceiling at all, a stuck HTTP
      // request inside the poll would pin the tool forever.
      const ceiling = ((wait ?? 900) + 120) * 1000
      return invoke(deps, argv, { timeoutMs: ceiling })
    },
  })

  make({
    name: 'kaggle_run',
    description:
      '一条命令跑完整链路：prepare → baseline → iterate → write-sub →（可选）提交 → 读分。最短路径，先用它。',
    parameters: {
      slug: slugParam.slug,
      rounds: { type: 'number', description: 'Iteration rounds (0 skips iteration).' },
      submit: { type: 'boolean', description: 'Submit at the end (still needs confirm).' },
      confirm: { type: 'boolean', description: 'Required together with submit: true.' },
      message: { type: 'string', description: 'Submission description.' },
      // The rest of the engine's `run` surface. Each of these existed in the
      // CLI and was unreachable from here, which meant an agent could not
      // reproduce a run a human had configured by hand — the two paths
      // produced different models from the same competition.
      folds: { type: 'number', description: 'CV folds (default 5).' },
      seed: { type: 'number', description: 'Random seed (default 42).' },
      validFrac: { type: 'number', description: '验证集比例（默认 0.2）。' },
      local: { type: 'string', description: '用本地目录代替 Kaggle 下载。' },
      model: { type: 'string', description: '指定模型（默认由 LLM 通道选）。' },
      target: { type: 'string', description: '指定标签列（默认按 schema 推断）。' },
      split: { type: 'string', description: "切分策略：'time' | 'group' | 'stratified' | 'random'。" },
      noSkill: { type: 'boolean', description: '不用 skill 桥接。' },
      noIntel: { type: 'boolean', description: '不抓公开解法情报（省一次网络往返）。' },
      parallel: { type: 'number', description: '并发候选数（默认 3）。' },
      search: { type: 'string', description: "搜索策略：'tree' | 'flat'。" },
      noLeakcheck: { type: 'boolean', description: '跳过静态泄漏审查（默认开）。' },
      sameFamily: { type: 'boolean', description: '只用同族候选（换种子/换参数）。' },
      foldsForOof: { type: 'number', description: '每个留存节点额外跑的 OOF 折数（0 = 跳过）。' },
      noBlend: { type: 'boolean', description: '不做多方案融合。' },
      blendTopK: { type: 'number', description: '融合候选上限（默认 6）。' },
      wait: { type: 'boolean', description: '提交后轮询到出分为止。' },
      waitTimeout: { type: 'number', description: '轮询上限（秒，引擎默认 900）。' },
      pollInterval: { type: 'number', description: '轮询间隔（秒，引擎默认 20）。' },
    },
    run: async (args) => {
      const settings = deps.settings()
      const slug = String(args.slug ?? '')
      const argv = ['run', slug]
      // `run` allows 0 rounds: that legitimately means "baseline only, skip
      // iteration and produce the baseline submission".
      const plan = planRounds(settings, args, 0)
      argv.push('--rounds', String(plan.effective))

      // Numbers are clamped rather than passed through: the engine treats a
      // negative fold count or a 0-second poll interval as its own default,
      // and a model that asks for -1 should get the default, not an argparse
      // surprise three layers down.
      const num = (value: unknown): number | undefined =>
        typeof value === 'number' && Number.isFinite(value) ? value : undefined
      const folds = num(args.folds)
      if (folds !== undefined) argv.push('--folds', String(Math.max(2, Math.round(folds))))
      const seed = num(args.seed)
      if (seed !== undefined) argv.push('--seed', String(Math.round(seed)))
      const validFrac = num(args.validFrac)
      if (validFrac !== undefined) argv.push('--valid-frac', String(validFrac))
      if (typeof args.local === 'string' && args.local.trim()) argv.push('--local', args.local.trim())
      if (typeof args.model === 'string' && args.model.trim()) argv.push('--model', args.model.trim())
      // `target` is the LABEL COLUMN name ("Survived"), which is what the schema
      // description promises and what `prepare` takes. The engine's `run --target`
      // is `type=float` and flows into `target_score` — the score at which to stop
      // searching. Passing a column name there made argparse abort with
      // "invalid float value", so a documented call never even started; a numeric
      // column name ("1") was worse, silently becoming a stop threshold. There is
      // no engine flag for the label column on `run`: `prepare` writes it into
      // meta.json, so it is set there (kaggle_prepare { target }) before this.
      if (typeof args.split === 'string' && args.split.trim()) argv.push('--split', args.split.trim())
      if (args.noSkill === true) argv.push('--no-skill')
      if (args.noIntel === true) argv.push('--no-intel')
      const parallel = num(args.parallel)
      if (parallel !== undefined) argv.push('--parallel', String(Math.max(1, Math.round(parallel))))
      if (typeof args.search === 'string' && args.search.trim()) argv.push('--search', args.search.trim())
      if (args.noLeakcheck === true) argv.push('--no-leakcheck')
      if (args.sameFamily === true) argv.push('--same-family')
      const foldsForOof = num(args.foldsForOof)
      if (foldsForOof !== undefined) argv.push('--folds-for-oof', String(Math.max(0, Math.round(foldsForOof))))
      if (args.noBlend === true) argv.push('--no-blend')
      const blendTopK = num(args.blendTopK)
      if (blendTopK !== undefined) argv.push('--blend-top-k', String(Math.max(2, Math.round(blendTopK))))

      const wantsSubmit = args.submit === true
      let withheld: string | undefined
      if (wantsSubmit) {
        const gate = submitGate(settings, { confirm: args.confirm })
        if (gate.willSubmit) {
          if (typeof args.message === 'string' && args.message.trim()) argv.push('--message', args.message.trim())
          if (args.wait === true) argv.push('--wait')
          const wait = num(args.waitTimeout)
          if (wait !== undefined) argv.push('--wait-timeout', String(Math.max(10, Math.round(wait))))
          const poll = num(args.pollInterval)
          if (poll !== undefined) argv.push('--poll-interval', String(Math.max(1, Math.round(poll))))
          argv.push(...gate.argv)
        } else {
          withheld = gate.withheldReason
        }
      }
      const run = await invoke(deps, argv, { timeoutMs: 0 })
      // `run --yes` shares the engine's deadline gate (exit 4) with `submit`.
      // Translate it before the generic extras, or the model retrains a file
      // that no competition will ever accept.
      if (typeof run.exitCode === 'number' && run.exitCode === 4) {
        return result(closedCompetitionResult(run, slug))
      }
      // Both the clamp and the withheld submission are facts the caller would
      // otherwise have to infer from engine output. State them.
      const extra: Record<string, unknown> = {}
      if (plan.note) {
        extra.rounds = plan
        extra.roundsNote = plan.note
      }
      if (withheld) {
        extra.submitWithheld = withheld
        extra.hint = browserHint(deps, `https://www.kaggle.com/competitions/${slug}`)
      }
      if (Object.keys(extra).length === 0) return run
      return result({ ...run, ...extra })
    },
  })

  // ── advanced ─────────────────────────────────────────────────────────────

  make({
    name: 'kaggle_solutions',
    description: '检索榜单上的公开解法 writeup。需要可选的 kaggle-skill 桥接；没装时返回安装方式而不是报错。',
    parameters: {
      slug: slugParam.slug,
      top: { type: 'number', description: 'How many writeups (default 3).' },
    },
    run: async (args) => {
      const argv = ['solutions', String(args.slug ?? '')]
      if (typeof args.top === 'number' && Number.isFinite(args.top)) argv.push('--top', String(Math.round(args.top)))
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_blend',
    description: '多方案融合：按 OOF 拟合权重、剔除高相关候选。需要已归档节点带 OOF（先用 kaggle_oof 补）。',
    parameters: {
      slug: slugParam.slug,
      topK: {
        type: 'number',
        description: '参与融合的候选上限（按单模型表现排序取前 k，引擎默认 6）。',
      },
    },
    run: async (args) => {
      const argv = ['blend', String(args.slug ?? '')]
      // The engine has accepted --top-k all along; the tool simply never passed
      // it, so a caller could not widen or narrow the pool without editing code.
      if (typeof args.topK === 'number' && Number.isFinite(args.topK)) {
        argv.push('--top-k', String(Math.max(2, Math.round(args.topK))))
      }
      return invoke(deps, argv, { timeoutMs: 0 })
    },
  })

  make({
    name: 'kaggle_archive',
    description: '把跑通的迭代节点归档（代码 + 预测），只增不删，用于复现与回退。',
    parameters: {
      slug: slugParam.slug,
      // The engine archives by walking `gen_*` for nodes that succeeded — it
      // takes `--backfill`, not `--node`. The old `--node` here made every
      // archive call with a node id fail with `unrecognized arguments`.
      backfill: {
        type: 'boolean',
        description: '把现有 gen_* 里跑通的节点全部补归档（默认只处理当前 best）。',
      },
    },
    run: async (args) => {
      const argv = ['archive', String(args.slug ?? '')]
      if (args.backfill === true) argv.push('--backfill')
      return invoke(deps, argv)
    },
  })

  make({
    name: 'kaggle_restore',
    description: '回退到某个已归档节点（之后 write-sub 会用它的预测）。',
    parameters: {
      slug: slugParam.slug,
      node: { type: 'string', required: true, description: 'Archived node id.' },
    },
    run: async (args) => {
      const node = String(args.node ?? '').trim()
      if (!node) return result({ ok: false, error: 'node 不能为空（见 journal.json 的节点 id）' })
      return invoke(deps, ['restore', String(args.slug ?? ''), '--node', node])
    },
  })

  make({
    name: 'kaggle_oof',
    description: '给已归档节点补跑 K 折 OOF 预测。融合权重需要它；只在确定要留的节点上跑，费时。',
    parameters: {
      slug: slugParam.slug,
      folds: { type: 'number', description: 'OOF folds (default 5).' },
      node: {
        type: 'string',
        description: '只补指定节点 id（推荐：不带它会遍历所有归档节点，代价大得多）。',
      },
      force: { type: 'boolean', description: '已有 OOF 也重跑。' },
      // Both were CLI-only. `timeout` is the only knob when a slow competition
      // legitimately needs more than the 900 s default, and `noContainer` is the
      // single switch that lets a run opt out of the AppContainer sandbox — a
      // decision the user should be able to make from here rather than by
      // editing the engine call.
      timeout: { type: 'number', description: '单节点超时（秒，引擎默认 900）。' },
      noContainer: { type: 'boolean', description: '不用 AppContainer 沙箱（仅排障时用）。' },
    },
    run: async (args) => {
      const argv = ['oof', String(args.slug ?? '')]
      if (typeof args.folds === 'number' && Number.isFinite(args.folds)) argv.push('--folds', String(Math.round(args.folds)))
      // `--node` matters more than it looks: without it the engine walks every
      // archived node, and each one is a full K-fold re-fit. A single-node
      // refill is the common case, so leaving it unexposed made the cheaper
      // path unreachable from the tool surface.
      if (typeof args.node === 'string' && args.node.trim()) argv.push('--node', args.node.trim())
      if (args.force === true) argv.push('--force')
      const timeout = typeof args.timeout === 'number' && Number.isFinite(args.timeout)
        ? Math.max(60, Math.round(args.timeout))
        : undefined
      if (timeout !== undefined) argv.push('--timeout', String(timeout))
      if (args.noContainer === true) argv.push('--no-container')
      return invoke(deps, argv, { timeoutMs: 0 })
    },
  })

  make({
    name: 'kaggle_prune',
    description:
      '清理无用的 gen_* 候选目录（保留已归档与当前 best）。默认只列清单；dryRun:false + confirm:true 才真删。返回里有 removed（真删掉几个）与 freed_bytes。',
    parameters: {
      slug: slugParam.slug,
      dryRun: { type: 'boolean', description: 'Default true: only list what would be deleted.' },
      // The engine's real-delete switch is `--yes`, and this wrapper never sent
      // it: `prune` could only ever preview. Exposing the flag is not enough on
      // its own — deleting a candidate tree is irreversible, so it goes through
      // the same confirmation gate the submit path uses.
      confirm: { type: 'boolean', description: '真实删除时需要 true（防误删）。' },
    },
    run: async (args) => {
      const argv = ['prune', String(args.slug ?? '')]
      if (args.dryRun !== false) {
        argv.push('--dry-run')
        return invoke(deps, argv)
      }
      const gate = submitGate(deps.settings(), { confirm: args.confirm })
      if (!gate.willSubmit) {
        // Withholding `--yes` silently would read like a successful delete: the
        // engine still prints the list it *would* remove. So run that preview
        // for real and hand back the same `preview` field the deleting path
        // returns — the caller should not have to read a different shape
        // depending on which branch it landed in.
        const preview = await invoke(deps, ['prune', String(args.slug ?? ''), '--dry-run'])
        return result({
          ok: true,
          dryRun: true,
          reason: gate.withheldReason,
          preview,
          hint: '这次只列了清单。要真删，传 dryRun:false 且 confirm:true。',
        })
      }
      // Preview first: one extra argv run buys the caller the exact list that
      // disappeared, which is the only record left after a recursive delete.
      const preview = await invoke(deps, ['prune', String(args.slug ?? ''), '--dry-run'])
      const run = await invoke(deps, [...argv, '--yes'])
      // No `deleted` field: it used to be `run.ok`, and `ok` only says the
      // command exited 0 — a competition with nothing to prune answers 0 too,
      // so the reply claimed a deletion that never happened. `preview` (the
      // exact list) plus the engine's own output is the honest record.
      return result({ ...run, dryRun: false, preview })
    },
  })

  make({
    name: 'kaggle_insights',
    description:
      '离线只读进展洞察：汇总本地产物、阶段、指纹/sha 一致性与下一步工具；不联网、不写盘、不消耗提交配额。',
    parameters: { slug: slugParam.slug },
    run: async (args) => invoke(deps, ['insights', String(args.slug ?? '')])
  })

  // ── integration ──────────────────────────────────────────────────────────

  make({
    name: 'kaggle_ego_status',
    description: 'ego 浏览器是否可用（可选组件）。可用时 agent 能在必须点按钮的场景自动接管。',
    parameters: {},
    run: async () =>
      result({
        ok: true,
        available: deps.egoAvailable(),
        detail: deps.egoAvailable()
          ? 'ego 工具已注入，可用 ego_navigate / ego_click'
          : '未安装 dsh-ego-browser。可选：面板「安装 ego」会把它装进当前 profile。',
      }),
  })

  make({
    name: 'kaggle_ego_install',
    description:
      '一键安装 dsh-ego-browser 到当前 profile（可选组件）。会修改 profile 的 package.json 与装配层，失败自动回滚。',
    parameters: {
      version: { type: 'string', description: 'Version range; default from settings.' },
    },
    run: async (args) =>
      result({
        ok: true,
        delegated: true,
        version: typeof args.version === 'string' && args.version.trim() ? args.version.trim() : deps.settings().egoVersion,
        note: '安装动作由宿主执行（面板「安装 ego」或 /api/yuan-kaggle/install-ego），工具侧只报告状态',
        available: deps.egoAvailable(),
      }),
  })
}

/** `kaggle_help` content. Kept short: it competes for the model's attention. */
export function helpPayload(topic: string): ToolResult {
  const pipeline = {
    ok: true,
    topic: 'pipeline',
    stages: [
      '1 kaggle_setup — 初始化引擎环境（首次一次性）',
      '2 kaggle_info + kaggle_prepare — 看指标、下数据、切分',
      '3 kaggle_baseline — 拿到 CV 参照分',
      '4 kaggle_iterate — LLM 迭代特征工程（需要 LLM）',
      '5 kaggle_write_sub + kaggle_validate — 生成并校验提交文件',
      '6 kaggle_submit → kaggle_receipt — 提交并读回真实榜分',
    ],
    shortest: 'kaggle_run { slug, rounds, submit, confirm }',
    notes: [
      '提交会消耗当日配额；不带 confirm 只做预检。',
      '迭代不消耗 Kaggle 配额，只花本地时间与 LLM。',
      '大比赛先跑 baseline 看耗时，再决定 iterate 轮数。',
    ],
  }
  const tools = {
    ok: true,
    topic: 'tools',
    core: [
      'kaggle_doctor / kaggle_setup / kaggle_smoke / kaggle_connect',
      'kaggle_list / kaggle_info / kaggle_status / kaggle_leaderboard',
      'kaggle_prepare / kaggle_baseline / kaggle_iterate',
      'kaggle_write_sub / kaggle_rules / kaggle_validate / kaggle_submit / kaggle_receipt',
      'kaggle_run / kaggle_insights / kaggle_help',
    ],
    advanced: [
      'kaggle_solutions / kaggle_blend / kaggle_archive / kaggle_restore / kaggle_oof / kaggle_prune',
      'kaggle_ego_status / kaggle_ego_install',
    ],
  }
  const submit = {
    ok: true,
    topic: 'submit',
    rules: [
      'requireConfirm 开启时，必须有 confirm: true 才会真正提交。',
      'autoSubmit 只允许 agent 自行决定调用，不跳过 confirm。',
      '未加入比赛不是门槛：实测提交动作本身会把账号加入比赛。',
      '校验（kaggle_validate）不评分，但能挡住白烧配额的错文件。',
    ],
  }
  const trouble = {
    ok: true,
    topic: 'trouble',
    items: [
      '提示先初始化 → 调 kaggle_setup 或点面板「初始化环境」。',
      '提交报「上传通道未就绪」→ Kaggle 上传落在 Google 存储，需要本地代理；面板可填 uploadProxy。',
      '提交报 403 要求接受规则 → 用 ego 打开 /competitions/<slug>/rules 点 Join，或手动点一次。',
      'CV 很高但榜分很低 → 小数据集的 CV 波动大，先看 kaggle_status 的历史提交再判断。',
      '迭代很卡 → 本机 LightGBM n_jobs>1 会挂，threads 保持 1。',
    ],
  }
  if (topic === 'tools') return tools
  if (topic === 'submit') return submit
  if (topic === 'trouble') return trouble
  return { ...pipeline, also: ['tools', 'submit', 'trouble'] }
}

/** True when the engine sources are where we expect them. */
export function enginePresent(engineDir: string): boolean {
  return existsSync(join(engineDir, 'kauto', 'cli.py'))
}

