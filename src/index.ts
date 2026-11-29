/**
 * src/index.ts — the host half: config, tools, routes, and the two installers.
 *
 * Nothing in here implements Kaggle or modelling semantics. It resolves settings
 * into paths, finds a Python, hands argv to the engine, and reports what came
 * back. That split is what keeps the 66-engine-test suite meaningful after the
 * plugin has been wrapped around it.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-tools'
import { Config, DEFAULTS, ENTRY_ID, resolveConfig, type Settings } from './config.ts'
import { engineRootFor, resolvePaths, ENGINE_DIR, type ResolvedPaths } from './paths.ts'
import { findPython } from './python.ts'
import { venvPython } from './paths.ts'
import { installEngine, readStatus, type EngineStatus } from './setup.ts'
import { runEngine } from './runner.ts'
import { readHostModelSelection, type HostModelSelection } from './host-model.ts'
import { installCompanion, EGO_ENTRY_ID, EGO_PACKAGE, versionProblem, type InstallOutcome } from './installer.ts'
import { createJobBoard } from './jobs.ts'
import { registerRoutes, type RouteHost, type RouteRegister } from './routes.ts'
import type { CredentialReader } from './auth.ts'
import { registerTools, type ToolDeps } from './tools.ts'
import { promptText } from './prompt.ts'

export { Config, DEFAULTS, ENTRY_ID, resolveConfig }
export type { Settings }

export const name = 'dsh-yuan-kaggle-auto'
export const inject = ['tools']

/** Optional services are read through ctx.get, never required. */
interface HostServices {
  subprocess?: { spawn: ToolsSpawn }
  loader?: { create(options: { id: string; name: string; config?: Record<string, unknown> }): Promise<unknown> }
  webServer?: {
    register(route: { path: string; handler: RouteHandler }): () => void
    /** The address the server bound to; a concrete IP literal, never a wildcard. */
    readonly host?: string
    readonly port?: number
    readonly protocol?: string
  }
  /**
   * The host's credential store, read-only here.
   *
   * The panel routes need the browser-session secret to verify the session
   * cookie the host issued (see src/auth.ts). They only ever call readRecord;
   * writing that record would rotate the host's own sessions.
   */
  credentials?: { readRecord(key: string): Promise<unknown> }
  systemPrompt?: unknown
}

type ToolsSpawn = NonNullable<ToolDeps['subprocess']>
type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void> | void

/**
 * Read an optional host service.
 *
 * `ctx.<service>` is a getter trap installed by cordis: touching any property
 * the plugin did not declare in `inject` throws
 * `cannot get property "<name>" without inject`. Reading `ctx.subprocess`
 * directly therefore threw inside `apply` and the whole plugin landed in
 * `[failed]` — 26 tools, 10 routes and the panel, none of them registered.
 *
 * `ctx.reflect.get(name)` is the documented read for a service you can live
 * without: it resolves to `undefined` when nobody provides it, and it does not
 * throw for undeclared names. Plain-object hosts (the unit tests) have no
 * `reflect`, so they fall through to a direct property read.
 */
/**
 * Read a string-valued getter off a host service.
 *
 * The webserver exposes `host`/`protocol` as getters; a host stub in tests may
 * not have them at all. Reading through a helper keeps the optionality in one
 * place instead of scattering `?.` and `typeof` checks at the call site.
 */
function readString(source: unknown, key: string): string | undefined {
  if (!source || typeof source !== 'object') return undefined
  const value = (source as Record<string, unknown>)[key]
  return typeof value === 'string' && value ? value : undefined
}

function service<T>(ctx: Context, name: string): T | undefined {
  const reflect = (ctx as unknown as { reflect?: { get?(serviceName: string): unknown } }).reflect
  if (reflect && typeof reflect.get === 'function') {
    return reflect.get(name) as T | undefined
  }
  return (ctx as unknown as Record<string, unknown>)[name] as T | undefined
}

interface RouteRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
}

interface RouteResponse {
  statusCode: number
  setHeader(name: string, value: string): void
  end(body?: string): void
}

/** Serialise per-key so two calls do not write the same work/<slug> tree. */
export function createLock(): (key: string) => Promise<() => void> {
  const chains = new Map<string, Promise<void>>()
  return async (key: string) => {
    const previous = chains.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    chains.set(key, previous.then(() => current))
    await previous
    return () => {
      release()
      if (chains.get(key) === current) chains.delete(key)
    }
  }
}

export interface HostBridge {
  settings(): Settings
  paths(): ResolvedPaths
  status(): Promise<EngineStatus>
  setup(options?: {
    force?: boolean
    onLine?: (line: { stream: string; text: string }) => void
    signal?: AbortSignal
  }): Promise<unknown>
  installEgo(options?: { version?: string; signal?: AbortSignal }): Promise<InstallOutcome>
  /** Read-only leaderboard probe for the panel; resolves the engine's JSON. */
  leaderboard(slug: string, top?: number): Promise<Record<string, unknown>>
  /** Offline rehearsal: real pipeline against a bundled fixture, no quota spent. */
  smoke(onLine?: (line: string) => void, signal?: AbortSignal): Promise<{
    ok?: boolean
    steps?: Array<{ step: string; ok: boolean; seconds?: number; error?: string }>
    hint?: string
    not_covered?: string[]
  }>
  /** Serialises rehearsals against the `kaggle_smoke` tool. */
  smokeLock(): Promise<() => void>
  /** The plugin's one lock table; tools acquire through it. */
  lock: (key: string) => Promise<() => void>
  egoAvailable(): boolean
  /** Engine work root for the read-only observation routes. */
  workRoot(): string
  /** Live input-box model, read fresh at every engine call. */
  hostModel(): HostModelSelection | undefined
  jobs: ReturnType<typeof createJobBoard>
}

/**
 * Apply: register tools, routes and the optional prompt contribution.
 *
 * Every registration is wrapped in `ctx.effect` where the service offers one,
 * so an unload unwinds routes and timers rather than leaking them across a
 * plugin reload (measured failure mode in sibling plugins).
 */
export function apply(ctx: Context, config: Record<string, unknown> = {}): void {
  const bridge = createBridge(ctx as unknown as HostServices & Context, config as unknown as Settings)
  const registrar = (ctx as unknown as { tools: { register(tool: unknown): void } }).tools
  registerTools((tool) => registrar.register(tool), {
    settings: bridge.settings,
    paths: bridge.paths,
    python: async () => {
      const settings = bridge.settings()
      const paths = bridge.paths()
      // Re-read the venv on every call rather than trusting a cached answer.
      //
      // The cache used to be filled on first use and then returned forever.
      // Setup creates the venv *after* the plugin is already live, so the very
      // first tool call (which setup itself needs — `kaggle_setup` resolves an
      // interpreter before it hands over to the host installer) cached the bare
      // PATH python. Every later call got that same pandas-less interpreter and
      // reported `ModuleNotFoundError: No module named 'pandas'` while the venv
      // sat there fully populated — measured after a successful setup.
      //
      // The venv is the only candidate that can gain dependencies at runtime,
      // so it is re-checked each time; everything else stays on the cache.
      const venv = venvPython(paths.venvDir)
      if (existsSync(venv)) {
        if (bridge.lastPython !== venv) bridge.lastPython = venv
        return { ok: true as const, python: venv }
      }
      const known = bridge.lastPython
      if (known) return { ok: true as const, python: known }
      const found = await findPython(settings, process.env)
      if (!found.ok) return { ok: false as const, reason: found.reason, hint: found.hint }
      bridge.lastPython = found.candidate.command
      return { ok: true as const, python: found.candidate.command }
    },
    subprocess: service<ToolsSpawn>(ctx, 'subprocess'),
    hostModel: bridge.hostModel,
    egoAvailable: bridge.egoAvailable,
    setup: (force?: boolean) => bridge.setup({ force }),
    acquire: bridge.lock,
  })

  const server = service<NonNullable<HostServices['webServer']>>(ctx, 'webServer')
  if (server && typeof server.register === 'function') {
    // The host registrar takes `{ path, handler }`, not `(path, handler)` —
    // see RouteRegister in routes.ts for the reference.
    //
    // Its return value MUST be passed through: it is the per-route disposer, and
    // a block-bodied arrow that drops it leaves routes.ts's `disposers` list
    // empty forever. The teardown then unregisters nothing, so after a plugin
    // reload the old handlers keep answering (and mutating) against a dead
    // bridge — the reload looks clean while two copies of every route run.
    const register: RouteRegister = (options) => server.register?.(options)
    // The guard needs the server's own identity, not a hard-coded 127.0.0.1:
    // the host may bind a LAN address, and the cookie the browser presents is
    // keyed on the authority it actually used. Reading them here means one
    // source of truth (the webserver) instead of a second config to drift.
    const host: RouteHost = {
      credentials: service<CredentialReader>(ctx, 'credentials'),
      bindHost: readString(server, 'host'),
      secure: readString(server, 'protocol') === 'https:',
      onDegraded: (reason) => {
        // Loud once, then silent: a per-request log line would bury the panel's
        // own output, and the state cannot change without a reload.
        console.warn('[yuan-kaggle-auto] ' + reason)
      },
    }
    const dispose = registerRoutes(register, bridge, host)
    ;(ctx as unknown as { effect?: (fn: () => () => void) => void }).effect?.(() => dispose)
  }

  // The host's real API is systemPrompt.section(), not addSection(). Its
  // function-valued `text` is re-evaluated on every assembly pass, so a
  // settings edit refreshes the prompt without a remount.
  const off = registerPromptSection(ctx, bridge.settings)
  if (off) (ctx as unknown as { effect?: (fn: () => () => void) => void }).effect?.(() => off)
}

/** Unique section name — must not collide with ego-browser's rules section. */
const PROMPT_SECTION_NAME = 'yuan-kaggle-auto'
/** Ascending order; 50 keeps our guidance ahead of ego's order 60. */
const PROMPT_SECTION_ORDER = 50

/**
 * Register the Kaggle guidance in the host's systemPrompt service.
 *
 * The host's SystemPrompt exposes `section()`, never `addSection()` — the
 * old call was a ghost API and injected nothing. A function `text` is read
 * on every assembly, so changing requireConfirm/autoSubmit takes effect
 * immediately. This mirrors the host's own ego-browser live rules section.
 * Feature-detected: a host without the service degrades quietly.
 */
export function registerPromptSection(
  ctx: Context,
  settings: () => Settings,
): (() => void) | undefined {
  const systemPrompt = service<{
    section?(section: {
      name: string
      order: number
      text: (context?: unknown) => string
    }): () => void
  }>(ctx, 'systemPrompt')
  if (!systemPrompt || typeof systemPrompt.section !== 'function') return undefined
  const dispose = systemPrompt.section({
    name: PROMPT_SECTION_NAME,
    order: PROMPT_SECTION_ORDER,
    text: () => promptText(resolveConfig(settings())),
  })
  return typeof dispose === 'function' ? dispose : undefined
}

/** Everything the tools, routes and panel read from, in one place. */
function createBridge(ctx: HostServices & Context, raw: Settings): HostBridge & { lastPython?: string } {
  // The Loader owns the live config; `resolveConfig` unwraps volatile refs.
  const source = (): Record<string, unknown> => {
    const entry = (ctx as unknown as { fiber?: { entry?: { options?: { config?: unknown } } } })
      .fiber?.entry?.options?.config
    return (entry ?? raw) as Record<string, unknown>
  }
  const settings = (): Settings => resolveConfig(source())
  const paths = (): ResolvedPaths => resolvePaths(settings())
  const jobs = createJobBoard()
  // One lock table for the whole plugin. The `kaggle_smoke` tool takes
  // `smoke`, and the panel's rehearsal must queue behind it rather than run
  // beside it — two shared maps would defeat that.
  const lock = createLock()

  const bridge: HostBridge & { lastPython?: string } = {
    settings,
    paths,
    workRoot: () => paths().workRoot,
    hostModel: () => readHostModelSelection(ctx),
    jobs,
    lock,
    smokeLock: () => lock('smoke'),
    status: async () => {
      const egoAvailable = bridge.egoAvailable()
      return readStatus(settings(), paths(), { ego: { available: egoAvailable } })
    },
    setup: async (options = {}) => {
      const job = jobs.start('setup')
      try {
        const outcome = await installEngine(settings(), paths(), {
          force: options.force,
          onLine: (line) => job.push(line.text),
          // A cancelled panel job must stop pip, not just stop watching it:
          // the child holds the venv lock, so an orphaned install keeps the
          // next attempt waiting on a stale process.
          signal: options.signal,
        })
        job.finish(outcome.ok)
        if (outcome.ok) bridge.lastPython = venvPython(paths().venvDir)
        return outcome
      } catch (error) {
        job.finish(false)
        throw error
      }
    },
    installEgo: async (options = {}) => {
      const job = jobs.start('install-ego')
      try {
        const requested = options.version?.trim()
        // A caller-supplied version is validated before it reaches argv: the
        // route takes it straight from an HTTP body, and `pnpm add name@<x>`
        // treats a leading `-` as a flag. See versionProblem in installer.ts.
        if (requested) {
          const problem = versionProblem(requested)
          if (problem) {
            job.push(problem)
            job.finish(false)
            return { ok: false, steps: [{ step: 'resolve', ok: false, detail: problem }], error: problem }
          }
        }
        const version = requested || settings().egoVersion
        const outcome = await installCompanion(
          {
            spec: `${EGO_PACKAGE}@${version}`,
            entryId: EGO_ENTRY_ID,
            packageName: EGO_PACKAGE,
            // Same reasoning as `setup`: a cancelled install must abort the
            // package manager, or the child keeps writing into the profile after
            // the panel has already reported the job as finished. The signal
            // travels on the request (InstallRequest.signal), not as an extra
            // argument.
            signal: options.signal,
          },
          service<NonNullable<HostServices['loader']>>(ctx, 'loader'),
          undefined,
          process.platform,
        )
        job.finish(outcome.ok)
        return outcome
      } catch (error) {
        job.finish(false)
        throw error
      }
    },
    leaderboard: async (slug: string, top = 10) => {
      // Read-only, one network round trip: no job, no lock. A panel that has to
      // poll for a leaderboard read feels broken even when it is not.
      const found = await findPython(settings(), process.env)
      if (!found.ok) {
        return { ok: false, error: found.reason, hint: found.hint, needsSetup: true }
      }
      const venv = venvPython(paths().venvDir)
      const python = existsSync(venv) ? venv : found.candidate.command
      const run = await runEngine(['leaderboard', slug, '--top', String(Math.max(1, top))], {
        python,
        paths: paths(),
        settings: settings(),
        subprocess: service<ToolsSpawn>(ctx, 'subprocess'),
        hostModel: () => readHostModelSelection(ctx),
      }, { timeoutMs: 120_000 })
      const value = run.value
      if (run.ok && value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return { ok: true, ...(value as Record<string, unknown>) }
      }
      return {
        ok: run.ok,
        error: run.error,
        stdout: run.stdout.trim().slice(-1200) || undefined,
        stderr: run.stderr.trim().slice(-800) || undefined,
      }
    },
    smoke: async (onLine?: (line: string) => void, signal?: AbortSignal) => {
      // Reuses `runEngine` so the rehearsal travels the same path a real run
      // does (same interpreter, same env contract, same cwd rule). A smoke test
      // that spawns differently from production would prove nothing about it.
      //
      // Locked on the same key the `kaggle_smoke` tool uses. The engine gives
      // each rehearsal its own `mkdtemp` root, so two concurrent runs cannot
      // corrupt each other's files — but each one trains LightGBM three times.
      // A panel click and a model calling the tool at the same moment would
      // double that cost and tell nobody anything new.
      const release = await bridge.smokeLock()
      try {
        const found = await findPython(settings(), process.env)
        if (!found.ok) {
          return { ok: false, hint: found.reason, steps: [] }
        }
        const venv = venvPython(paths().venvDir)
        const python = existsSync(venv) ? venv : found.candidate.command
        const run = await runEngine(['smoke'], {
          python,
          paths: paths(),
          settings: settings(),
          subprocess: service<ToolsSpawn>(ctx, 'subprocess'),
          hostModel: () => readHostModelSelection(ctx),
        }, {
          // The rehearsal trains LightGBM three times over a 1200-row fixture;
          // measured ~5 s, so ten minutes is a generous ceiling for a slow machine.
          timeoutMs: 10 * 60 * 1000,
          onLine: onLine ? (line) => { if (line.text.trim()) onLine(line.text) } : undefined,
          // Cancelling the panel job must stop the rehearsal, not just stop
          // watching it: it holds the same 'smoke' lock the tool takes, so an
          // orphaned run makes the next smoke/run queue behind a process the
          // user believes they already cancelled.
          signal,
        })
        const value = run.value
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          return value as {
            ok?: boolean
            steps?: Array<{ step: string; ok: boolean; seconds?: number; error?: string }>
            hint?: string
            not_covered?: string[]
          }
        }
        return { ok: false, hint: run.error ?? 'smoke 未返回可解析结果', steps: [] }
      } finally {
        release()
      }
    },
    egoAvailable: () => {
      const registry = service<{ has?(name: string): boolean }>(ctx, 'tools')
      return Boolean(registry?.has?.('ego_navigate'))
    },
  }
  return bridge
}

export const ConfigSchema = Config as unknown as z<Record<string, unknown>>

/** Where the engine lives, exposed for the panel and for tests. */
export const engineDirectory = ENGINE_DIR

/** Root the engine will treat as writable, for the panel's "working directory" row. */
export function engineWritableRoot(workRoot: string): string {
  return engineRootFor(workRoot)
}

/** Convenience for the panel: is the shipped engine present at all? */
export function engineSourcesPresent(): boolean {
  return existsSync(join(ENGINE_DIR, 'kauto', 'cli.py'))
}
