/**
 * src/routes.ts — the HTTP surface behind the settings panel.
 *
 * Guarding is the interesting part: these routes install npm packages, spend
 * Kaggle quota and run multi-minute jobs, and they are mounted on
 * `/api/yuan-kaggle`, a prefix the host's own `/api` admission check never sees.
 * So a request is trusted only when BOTH fences in ./auth.ts pass:
 *   1. transport — Host must be us (loopback / our bind address) and Origin,
 *      when present, must be the same authority; this is what a DNS-rebinding
 *      or cross-site request fails;
 *   2. session — the `dsh-auth-<authority>` cookie must carry a valid HMAC for
 *      the host's browser-session secret, unexpired and issued for this
 *      authority.
 *
 * When the host exposes no readable secret the guard degrades to the
 * structural check and logs that once — it never accepts a cookie that is
 * merely *named* right, which was the whole defect.
 *
 * Handler errors answer 5xx with a JSON envelope: a route that a client reads
 * as success while it failed is worse than a visible error.
 */
import type { JobBoard } from './jobs.ts'
import { readJobSlice } from './jobs.ts'
import type { EngineStatus } from './setup.ts'
import type { InstallOutcome } from './installer.ts'
import {
  authorizeRequest,
  hasSignedSession,
  isLoopbackRequest,
  isTrustedTransport,
  readSessionSecret,
  type CredentialReader,
} from './auth.ts'
import { SLUG_HINT, isSafeSlug } from './slug.ts'
import { join } from 'node:path'
import { listSlugs, readObservation } from './observe.ts'
import { engineRootFor } from './paths.ts'

export const BASE = '/api/yuan-kaggle'
export const STATUS_ROUTE = BASE + '/status'
export const SETUP_ROUTE = BASE + '/setup'
export const DOCTOR_ROUTE = BASE + '/doctor'
export const PROBE_LLM_ROUTE = BASE + '/probe-llm'
export const SMOKE_ROUTE = BASE + '/smoke'
export const INSTALL_EGO_ROUTE = BASE + '/install-ego'
export const LEADERBOARD_ROUTE = BASE + '/leaderboard'
export const INSTALL_SKILL_ROUTE = BASE + '/install-skill'
export const JOBS_ROUTE = BASE + '/jobs'
export const OBSERVE_ROUTE = BASE + '/observe'
export const OBSERVE_SLUGS_ROUTE = BASE + '/observe/slugs'
export const HOST_MODEL_ROUTE = BASE + '/host-model'

export interface RouteRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
  body?: unknown
  on?: (event: string, listener: (...args: unknown[]) => void) => void
}

export interface RouteResponse {
  statusCode: number
  setHeader(name: string, value: string): void
  end(body?: string): void
}

/**
 * The host registrar takes an object, not `(path, handler)`:
 *   register({ path, handler })
 * Confirmed against dsh-ego-browser/lib/index.js, which wraps the original
 * `register` as `rawRegister({ ...opts, handler })`.
 */
export interface RouteOptions {
  path: string
  handler: (req: RouteRequest, res: RouteResponse) => Promise<void> | void
}

/**
 * Registers one route and hands back its disposer. The host's `webServer` does
 * return one; typing it here is what makes `dispose()` a real unregister
 * instead of a bookkeeping gesture.
 */
export type RouteRegister = (options: RouteOptions) => (() => void) | void

/** What the routes need from the host half. */
export interface RouteBridge {
  settings(): { llmProvider: string; llmModel: string; skillBridgeDir: string; requireConfirm: boolean }
  status(): Promise<EngineStatus>
  setup(options?: { force?: boolean; signal?: AbortSignal }): Promise<unknown>
  installEgo(options?: { version?: string; signal?: AbortSignal }): Promise<InstallOutcome>
  /** Read-only leaderboard probe; returns the engine's JSON verbatim. */
  leaderboard(slug: string, top?: number): Promise<Record<string, unknown>>
  /** Runs the offline rehearsal; `onLine` receives progress text, `signal` cancels it. */
  smoke(onLine?: (line: string) => void, signal?: AbortSignal): Promise<{
    ok?: boolean
    steps?: Array<{ step: string; ok: boolean; seconds?: number; error?: string }>
    hint?: string
    not_covered?: string[]
  }>
  egoAvailable(): boolean
  /** The engine work root; observation files live under <root>/<slug>/. */
  workRoot(): string
  /** Live input-box model selection from the host, for the panel to display. */
  hostModel?(): { provider: string; model: string; reasoningEffort?: string } | undefined
  jobs: JobBoard
}

/**
 * What the guard needs from the host: the credentials service and the
 * webserver's own bind address / scheme.
 */
export interface RouteHost {
  credentials?: CredentialReader
  /** The address the server listens on, when it is not a loopback one. */
  bindHost?: string
  /** True when the panel is served over https. */
  secure?: boolean
  /** Extra authorities trusted from dsh-client-connection's own config. */
  trustedHosts?: readonly string[]
  /** Called once when the guard has to run without a verifiable secret. */
  onDegraded?: (reason: string) => void
}

const BODY_LIMIT = 64_000

function json(res: RouteResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

export class BodyTooLarge extends Error {
  constructor() {
    super('请求体超过 ' + String(BODY_LIMIT) + ' 字节上限')
    this.name = 'BodyTooLarge'
  }
}

/** Body as JSON, from whatever shape the host handed us. */
export function readBody(req: RouteRequest, timeoutMs = 5_000): Promise<Record<string, unknown>> {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object') {
    return Promise.resolve(req.body as Record<string, unknown>)
  }
  if (typeof req.on !== 'function') return Promise.resolve({})
  return new Promise((resolve, reject) => {
    let text = ''
    let settled = false
    // The timer must not outlive the read: one per request, five seconds each,
    // is a slow leak in a panel that polls every 500 ms.
    const timer = setTimeout(() => { done() }, timeoutMs)
    const finish = (): void => {
      settled = true
      clearTimeout(timer)
    }
    const done = (): void => {
      if (settled) return
      finish()
      if (!text.trim()) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(text) as unknown
        resolve(parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {})
      } catch {
        resolve({})
      }
    };
    req.on?.('data', (chunk: unknown) => {
      if (settled) return
      text += String(chunk)
      // Truncating here would hand the handler a half-parsed JSON document
      // that parses to `{}` — a silent "you sent nothing". Overflow is an
      // error the caller must see, not a fallback.
      if (text.length > BODY_LIMIT) {
        finish()
        reject(new BodyTooLarge())
      }
    });
    req.on?.('end', done)
    // An error mid-body means the JSON never arrived in full; resolving an
    // empty object here would report "you sent nothing" for a broken stream.
    req.on?.('error', (error: unknown) => {
      if (settled) return
      finish()
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

/** Register every panel route. Returns a disposer. */
export function registerRoutes(
  register: RouteRegister,
  bridge: RouteBridge,
  host: RouteHost = {},
): () => void {
  const disposers: Array<() => void> = []
  const trust = {
    bindHost: host.bindHost,
    secure: host.secure === true,
    trustedHosts: host.trustedHosts ?? [],
  }
  let warned = false

  /**
   * The one gate. Resolves true only when the request may act.
   *
   * The secret is read once per request rather than cached: a host that
   * rotates it (a new install, a credentials reset) must take effect without
   * a plugin reload, and the read is a map lookup behind one lock.
   */
  /**
   * Where the ENGINE actually writes its per-competition directories.
   *
   * NOT `bridge.workRoot()`. The engine is handed `KAUTO_ROOT = dirname(workRoot)`
   * (see runner.ts) and creates `<KAUTO_ROOT>/work/<slug>/`, so the two are the
   * same directory only while `workRoot` ends in "work". A user who points
   * `workRoot` at, say, D:/ml/kaggle-work got an observe tab that read a
   * directory nothing ever writes: no slugs listed, empty timeline, no error —
   * the panel looked like the engine had produced nothing at all.
   */
  const engineWorkRoot = (): string => join(engineRootFor(bridge.workRoot()), 'work')

  const trusted = async (req: RouteRequest): Promise<boolean> => {
    if (!hasSignedSession(req, trust)) return false
    const secret = await readSessionSecret(host.credentials)
    if (secret === undefined) {
      // Degraded mode is real (a host without the credentials service, or a
      // record shape we do not recognise), but "structural cookie only" is the
      // exact weakness this module replaced — `looksSigned` checks the SHAPE of
      // three base64url segments, not an HMAC, so any local process can mint one.
      // Keep the degraded path for the case it was written for (the single user
      // at this machine's keyboard) and nothing wider: loopback requests only.
      // A LAN visitor then arrives with a missing secret and a forged cookie and
      // is refused here, instead of being able to install packages or spend
      // Kaggle quota.
      const transport = isTrustedTransport(req, trust)
      const loopbackOnly = transport && isLoopbackRequest(req)
      if (!warned) {
        warned = true
        host.onDegraded?.(
          loopbackOnly
            ? '读不到宿主 browser-session 凭据：面板路由退化为「仅本机回环 + cookie 结构」校验'
            : '读不到宿主 browser-session 凭据，且请求不是本机回环：面板路由拒绝',
        )
      }
      return loopbackOnly
    }
    const result = await authorizeRequest(req, { ...trust, secret })
    return result.ok
  };

  const guarded = (
    handler: (req: RouteRequest, res: RouteResponse) => Promise<void>,
  ): ((req: RouteRequest, res: RouteResponse) => Promise<void>) =>
    async (req, res) => {
      if (!(await trusted(req))) {
        json(res, 401, { ok: false, error: 'unauthorized' })
        return
      }
      try {
        await handler(req, res)
      } catch (error) {
        // 5xx, not 200: a caller that treats the response envelope as the
        // request outcome must not read a failure as success.
        if (error instanceof BodyTooLarge) {
          json(res, 413, { ok: false, error: error.message, code: 'body-too-large' })
          return
        }
        // 400 is for "the caller sent something wrong", and this handler never
        // throws TypeError to say that: `readBody` resolves `{}` on bad JSON, so
        // a TypeError reaching here comes from server-side code (a property read
        // off a missing row, a bad cast inside a bridge call, a library
        // internal). Reporting those as 400 told the panel — and anything keyed
        // on the status — that the client was at fault, and no 5xx ever surfaced
        // to make the bug visible. Every unclassified failure is a 500.
        const status = 500
        json(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    };

  const onlyPost = (
    handler: (req: RouteRequest, res: RouteResponse) => Promise<void>,
  ): ((req: RouteRequest, res: RouteResponse) => Promise<void>) =>
    guarded(async (req, res) => {
      const method = (req.method ?? 'GET').toUpperCase()
      if (method !== 'POST') {
        json(res, 405, { ok: false, error: 'POST only' })
        return
      }
      await handler(req, res)
    });

  /** Run `task` after the response so the panel can start polling immediately. */
  const background = (
    kind: string,
    task: (
      job: { push: (line: string) => void; finish: (ok: boolean) => void },
      signal: AbortSignal,
    ) => Promise<boolean>,
    res: RouteResponse,
  ): void => {
    const controller = new AbortController()
    // The board's cancel hook aborts the engine child, so "取消" actually
    // stops work instead of only relabelling the job.
    const job = bridge.jobs.start(kind, () => { controller.abort(); });
    json(res, 200, { ok: true, jobId: job.id, kind })
    void task(job, controller.signal)
      .then((ok) => job.finish(ok))
      .catch((error: unknown) => {
        job.push(error instanceof Error ? error.message : String(error))
        job.finish(false)
      });
  };

  const add = (path: string, handler: (req: RouteRequest, res: RouteResponse) => Promise<void> | void): void => {
    const dispose = register({ path, handler })
    if (typeof dispose === 'function') disposers.push(dispose);
  };
  add(
    STATUS_ROUTE,
    guarded(async (_req, res) => {
      const status = await bridge.status()
      json(res, 200, { ok: true, ...status, ego: { available: bridge.egoAvailable() } })
    }),
  );

  add(
    SETUP_ROUTE,
    onlyPost(async (req, res) => {
      const body = await readBody(req)
      background(
        'setup',
        async (job, signal) => {
          job.push('开始初始化引擎环境（venv + 依赖）')
          const outcome = await bridge.setup({ force: body.force === true, signal })
          const record = outcome as {
            ok?: boolean
            steps?: Array<{ step: string; ok: boolean; detail?: string }>
            tail?: string
          }
          job.push(JSON.stringify(outcome, null, 2).split('\n').slice(0, 60).join('\n'))
          for (const step of record.steps ?? []) {
            job.push((step.ok ? 'OK  ' : 'FAIL') + ' ' + step.step + ': ' + (step.detail ?? ''))
          }
          if (record.tail) job.push('--- 输出尾部 ---\n' + record.tail)
          return Boolean(record.ok)
        },
        res,
      );
    }),
  );

  add(
    DOCTOR_ROUTE,
    onlyPost(async (_req, res) => {
      background(
        'doctor',
        async (job) => {
          const status = await bridge.status()
          for (const item of status.items) {
            job.push((item.level === 'ok' ? 'OK  ' : item.level === 'warn' ? 'WARN' : 'MISS') + ' ' + item.label + ': ' + (item.detail ?? ''))
            if (item.fix) job.push('    → ' + item.fix)
          }
          job.push('ready=' + String(status.ready))
          return status.ready
        },
        res,
      );
    }),
  );

  add(
    PROBE_LLM_ROUTE,
    onlyPost(async (_req, res) => {
      // Read-only: report the configured channel, never spend a token.
      const settings = bridge.settings()
      json(res, 200, {
        ok: true,
        provider: settings.llmProvider,
        model: settings.llmModel || '(auto)',
        note: '这一项只报告配置；真实连通性在第一次 iterate 时才会被验证。',
      });
    }),
  );

  add(
    SMOKE_ROUTE,
    onlyPost(async (_req, res) => {
      // A real rehearsal, not a status read: the engine runs
      // prepare → baseline → write-sub → validate against a bundled fixture,
      // which exercises Python, the dependencies, the splitter, LightGBM and
      // the submission shape without touching Kaggle or spending a quota slot.
      background(
        'smoke',
        async (job, signal) => {
          const status = await bridge.status()
          if (!status.ready) {
            job.push('引擎未就绪：先点「初始化环境」')
            for (const item of status.items) {
              job.push(item.label + ': ' + (item.detail ?? item.level))
              if (item.fix) job.push('    → ' + item.fix)
            }
            return false
          }
          job.push('开始离线演练（prepare → baseline → write-sub → validate）')
          // `signal` is what makes the panel's 取消 stop the rehearsal instead of
          // only stopping the polling for it.
          const result = await bridge.smoke((line) => job.push(line), signal)
          for (const step of result.steps ?? []) {
            job.push((step.ok ? 'OK  ' : 'FAIL') + ' ' + step.step + '  ' + String(step.seconds ?? '?') + 's' + (step.error ? '  ' + step.error : ''))
          }
          if (!result.ok && result.hint) job.push('→ ' + result.hint)
          if (result.ok) {
            job.push('')
            job.push('管线在本机可用。以下三项需要真凭据，由「体检」与第一次真实提交覆盖：')
            for (const item of result.not_covered ?? []) job.push('  · ' + item)
          }
          return Boolean(result.ok)
        },
        res,
      );
    }),
  );

  add(
    INSTALL_EGO_ROUTE,
    onlyPost(async (req, res) => {
      const body = await readBody(req)
      background(
        'install-ego',
        async (job, signal) => {
          job.push('安装 dsh-ego-browser（可选组件）')
          const outcome = await bridge.installEgo({
            version: typeof body.version === 'string' && body.version.trim() ? body.version.trim() : undefined,
            // Without this the cancel button relabelled the job while pnpm kept
            // installing into the user's profile.
            signal,
          })
          for (const step of outcome.steps) {
            job.push((step.ok ? 'OK  ' : 'FAIL') + ' ' + step.step + ': ' + (step.detail ?? ''))
          }
          if (outcome.error) job.push('error: ' + outcome.error)
          if (outcome.tail) job.push('--- 输出尾部 ---\n' + outcome.tail)
          return outcome.ok
        },
        res,
      );
    }),
  );

  add(
    INSTALL_SKILL_ROUTE,
    onlyPost(async (_req, res) => {
      // A git checkout into a user-chosen directory. Cloning 5 MB silently is
      // worse than handing the user the exact command, so this route reports
      // the plan instead of performing it.
      const settings = bridge.settings()
      const dir = settings.skillBridgeDir.trim()
      json(res, 200, {
        ok: true,
        configured: dir !== '',
        dir,
        command: dir
          ? 'git clone --depth 1 https://github.com/shepsci/kaggle-skill "' + dir + '"'
          : '先在设置里填写「skill 桥接目录」，再执行返回的 git clone 命令',
      });
    }),
  );

  add(
    LEADERBOARD_ROUTE,
    onlyPost(async (req, res) => {
      // 只读查询：不启动 job，直接把结果带回来（排行榜是一次网络往返，
      // 秒级完成，套上轮询反而让面板显得迟钝）。
      const body = await readBody(req)
      const slug = String(body.slug ?? '').trim()
      if (!slug) {
        json(res, 400, { ok: false, error: '需要 slug（比赛标识，如 titanic）' })
        return
      }
      if (!isSafeSlug(slug)) {
        json(res, 400, { ok: false, error: SLUG_HINT })
        return
      }
      const top = Number(body.top ?? 10)
      const result = await bridge.leaderboard(slug, Number.isFinite(top) ? Math.min(200, Math.max(1, Math.round(top))) : 10)
      json(res, 200, result)
    }),
  );
  // ── 当前输入框模型（只读）────────────────────────────────────────────
  // 面板显示"正在跟随哪个模型"。值来自宿主 agentDefaultModel，与引擎实际
  // 使用同一个源；引擎侧每次调用实时读，这里只暴露给面板看。
  add(
    HOST_MODEL_ROUTE,
    guarded(async (_req, res) => {
      const selection = bridge.hostModel?.()
      json(res, 200, { ok: true, selection: selection ?? null })
    }),
  );
  // ── 引擎会话观测（只读）──────────────────────────────────────────────
  // 观测对象是 Kaggle CLI 引擎跑模型时的会话原文与节点时间线，不是 DSH 自身会话。
  // 数据由引擎侧旁路写到 <workRoot>/<slug>/，这里只读，绝不改动引擎状态。
  add(
    OBSERVE_SLUGS_ROUTE,
    guarded(async (_req, res) => {
      json(res, 200, { ok: true, slugs: listSlugs(engineWorkRoot()) })
    }),
  );

  add(
    OBSERVE_ROUTE,
    guarded(async (req, res) => {
      const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '')
      const slug = (query.get('slug') ?? '').trim()
      if (!slug) {
        json(res, 400, { ok: false, error: '需要 slug（比赛标识）' })
        return
      }
      if (!isSafeSlug(slug)) {
        json(res, 400, { ok: false, error: SLUG_HINT })
        return
      }
      const rawSince = Number(query.get('since') ?? '0')
      const since = Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0
      const state = readObservation(engineWorkRoot(), slug, since)
      json(res, 200, { ok: true, ...state })
    }),
  );

  add(
    JOBS_ROUTE,
    guarded(async (_req, res) => {
      json(res, 200, {
        ok: true,
        jobs: bridge.jobs.list().map((job) => ({
          id: job.id,
          kind: job.kind,
          done: job.done,
          ok: job.ok,
          lines: job.lines.length,
          startedAt: job.startedAt,
          finishedAt: job.finishedAt,
        })),
      });
    }),
  );

  // Parameterised job endpoints. The host registrar matches exact paths, so the
  // job id travels in the query string instead of a path segment.
  add(
    BASE + '/job',
    guarded(async (req, res) => {
      const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '')
      const id = query.get('id') ?? ''
      const job = bridge.jobs.get(id)
      if (!job) {
        json(res, 404, { ok: false, error: 'no such job: ' + id })
        return
      }
      const offset = Number(query.get('offset') ?? '0')
      json(res, 200, { ok: true, id, kind: job.kind, ...readJobSlice(job, offset) });
    }),
  );

  add(
    BASE + '/job/cancel',
    onlyPost(async (req, res) => {
      const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '')
      const body = await readBody(req)
      const id = String(body.id ?? query.get('id') ?? '')
      const cancelled = bridge.jobs.cancel(id)
      json(res, 200, { ok: true, cancelled, id })
    }),
  );

  return () => {
    // Real unregistration, not just a forgotten list: the host registrar
    // returns a disposer per route, and a plugin reload must not leave the old
    // handlers bound to a dead bridge.
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      try {
        dispose?.()
      } catch {
        // A registrar that already dropped the route is not an error here.
      }
    }
  };
}