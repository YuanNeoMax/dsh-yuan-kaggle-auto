/**
 * tests/routes-behaviour.test.ts — `registerRoutes` 的真实行为。
 *
 * 此前 `routes-guard.test.ts` 只测了两个纯函数，`registerRoutes` 本身从未被
 * 调用过。它承担的是：10 条路由的注册、鉴权与方法判别、响应信封、后台任务的
 * 启动与日志写入、以及取消。
 *
 * 鉴权夹具必须是真的：旧版 `const COOKIE = 'dsh-auth-abc=token'` 在守卫开始验
 * HMAC 之后会被 transport/session 两道栅栏全拒，于是每个用例都会以 401 通过 ——
 * 一个因为错误原因而通过的测试比没有测试更糟。这里自己签一份 cookie，并把
 * secret 通过 registerRoutes 的第三参注入。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { registerRoutes, type RouteHost, type RouteRegister, type RouteOptions } from '../src/routes.ts'
import { cookieNameFor } from '../src/auth.ts'
import { createJobBoard } from '../src/jobs.ts'

const SECRET = Buffer.alloc(32, 7)
const HOST = '127.0.0.1:54475'
const b64 = (value: Buffer | string): string => Buffer.from(value).toString('base64url')

function signedCookie(now = Date.now()): string {
  const body = b64(JSON.stringify({ version: 1, authority: HOST, issuedAt: now, expiresAt: now + 86_400_000 }))
  return `${cookieNameFor(HOST)}=v1.${body}.${b64(createHmac('sha256', SECRET).update(body).digest())}`
}

/** A host that can verify the cookie — i.e. the one production actually has. */
const HOST_STUB: RouteHost = {
  credentials: { readRecord: async () => ({ kind: 'grant', payload: { version: 1, secret: b64(SECRET) } }) },
  bindHost: HOST,
}

interface Feigned {
  statusCode: number
  headers: Record<string, string>
  body: string
}

function makeRes(): Feigned & { setHeader(n: string, v: string): void; end(b?: string): void } {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value
    },
    end(body?: string) {
      res.body = body ?? ''
    },
  };
  return res
}

function makeReq(options: {
  method?: string;
  url?: string;
  cookie?: string | null;
  body?: unknown;
} = {}) {
  const headers: Record<string, string> = { host: HOST };
  if (options.cookie !== null) headers.cookie = options.cookie ?? signedCookie();
  return {
    method: options.method ?? 'POST',
    url: options.url ?? '/',
    headers,
    body: options.body,
  }
}

/** Collector: `RouteRegister` 的假实现，同时记下 disposer 被调用了几次。 */
function makeRegister(): {
  register: RouteRegister;
  routes: Map<string, RouteOptions>;
  disposed: () => number;
} {
  const routes = new Map<string, RouteOptions>();
  let disposed = 0;
  return {
    routes,
    disposed: () => disposed,
    register: (options) => {
      routes.set(options.path, options);
      return () => {
        disposed += 1;
        routes.delete(options.path);
      };
    },
  };
}

function makeBridge(overrides: Partial<Record<string, unknown>> = {}) {
  const jobs = createJobBoard();
  return {
    jobs,
    settings: () => ({
      llmProvider: 'auto',
      llmModel: '',
      skillBridgeDir: '',
      requireConfirm: true,
    }),
    status: async () => ({
      ready: true,
      items: [
        { id: 'python', label: 'Python', level: 'ok' as const, detail: '3.12' },
        { id: 'venv', label: '引擎环境', level: 'missing' as const, detail: '尚未初始化', fix: '点「初始化环境」' },
      ],
      paths: { venvDir: '/v', workRoot: '/w', engineDir: '/e' },
    }),
    setup: async () => ({ ok: true, steps: [{ step: 'venv', ok: true, detail: 'done' }] }),
    installEgo: async () => ({ ok: true, steps: [{ step: 'pnpm', ok: true, detail: 'ok' }] }),
    leaderboard: async () => ({ ok: true, team_count: 10, user_rank: 3 }),
    smoke: async (onLine?: (line: string) => void) => {
      onLine?.('演练开始');
      return { ok: true, steps: [{ step: 'prepare', ok: true, seconds: 0.1 }], not_covered: ['a', 'b', 'c'] };
    },
    egoAvailable: () => false,
    ...overrides,
  } as never
}

/** 轮询一个 job 直到完成（同步任务里 done 会立刻置位）。 */
async function settle(ms = 40): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function parse(res: Feigned): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>
}

describe('registerRoutes', () => {
  let register: RouteRegister;
  let routes: Map<string, RouteOptions>;

  beforeEach(() => {
    const made = makeRegister();
    register = made.register;
    routes = made.routes;
  })

  it('registers every panel route exactly once', () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    for (const path of [
      '/api/yuan-kaggle/status',
      '/api/yuan-kaggle/setup',
      '/api/yuan-kaggle/doctor',
      '/api/yuan-kaggle/probe-llm',
      '/api/yuan-kaggle/smoke',
      '/api/yuan-kaggle/install-ego',
      '/api/yuan-kaggle/install-skill',
      '/api/yuan-kaggle/leaderboard',
      '/api/yuan-kaggle/jobs',
      '/api/yuan-kaggle/job',
      '/api/yuan-kaggle/job/cancel',
    ]) {
      expect(routes.has(path)).toBe(true);
    }
  })

  it('really unregisters on dispose instead of forgetting the list', () => {
    const made = makeRegister();
    const dispose = registerRoutes(made.register, makeBridge(), HOST_STUB);
    const before = made.routes.size;
    dispose();
    expect(before).toBeGreaterThan(0);
    expect(made.routes.size).toBe(0);
    expect(made.disposed()).toBe(before);
  })

  it('rejects a request without any cookie', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/status')!.handler(makeReq({ cookie: null }), res as never);
    expect(res.statusCode).toBe(401);
    expect(parse(res)).toEqual({ ok: false, error: 'unauthorized' })
  })

  it('rejects a cookie that is merely named right', async () => {
    // S1 的原缺陷：名字对了就放行。
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    const forged = `${cookieNameFor(HOST)}=v1.aaaa.bbbb`;
    await routes.get('/api/yuan-kaggle/status')!.handler(makeReq({ cookie: forged }), res as never);
    expect(res.statusCode).toBe(401);
  })

  it('serves status with the engine report', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/status')!.handler(makeReq(), res as never);
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(body.ok).toBe(true);
    expect(body.ready).toBe(true);
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.ego).toEqual({ available: false });
    // A settings panel reading stale data is worse than one that waits.
    expect(res.headers['cache-control']).toBe('no-store');
  })

  it('rejects a non-POST on a POST-only route', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/setup')!.handler(makeReq({ method: 'GET' }), res as never);
    expect(res.statusCode).toBe(405);
    expect(parse(res)).toMatchObject({ ok: false });
  })

  it('answers setup immediately with a job id and runs the work in the background', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/setup')!.handler(makeReq({ body: { force: false } }), res as never);
    expect(res.statusCode).toBe(200);
    const body = parse(res);
    expect(typeof body.jobId).toBe('string');
    expect(body.kind).toBe('setup');
  })

  it('gives the job an 8-hex suffix so ids cannot be walked', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/setup')!.handler(makeReq(), res as never);
    const { jobId } = parse(res) as { jobId: string };
    expect(jobId).toMatch(/^job-\d+-[0-9a-f]{8}$/);
  })

  it('cancelling a job aborts the task signal, not just the label', async () => {
    let aborted = false;
    const bridge = makeBridge({
      setup: async (options: { signal?: AbortSignal }) => {
        options.signal?.addEventListener('abort', () => { aborted = true });
        await settle(30);
        return { ok: false, steps: [] };
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/setup')!.handler(makeReq(), res as never);
    const { jobId } = parse(res) as { jobId: string };
    const cancel = makeRes();
    await routes.get('/api/yuan-kaggle/job/cancel')!.handler(
      makeReq({ body: { id: jobId } }),
      cancel as never,
    );
    expect(parse(cancel)).toMatchObject({ ok: true, cancelled: true });
    await settle(60);
    expect(aborted).toBe(true);
  })

  it('writes the doctor checklist into the job log, including the fix hint', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/doctor')!.handler(makeReq(), res as never);
    const { jobId } = parse(res) as { jobId: string };
    await settle();
    const job = bridge.jobs.get(jobId)!;
    const log = job.lines.join('\n');
    expect(log).toContain('Python');
    // A missing component without its fix is just a complaint.
    expect(log).toContain('点「初始化环境」');
    expect(log).toContain('ready=true');
  })

  it('probe-llm is read-only and reports the configured channel', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/probe-llm')!.handler(makeReq(), res as never);
    const body = parse(res);
    expect(body.ok).toBe(true);
    expect(body.provider).toBe('auto');
    // The route must say it did not actually reach the provider — otherwise a
    // green result reads as "the LLM works", which it never proved.
    expect(String(body.note)).toContain('只报告配置');
  })

  it('smoke refuses to rehearse when the engine is not ready', async () => {
    const bridge = makeBridge({
      status: async () => ({
        ready: false,
        items: [{ id: 'venv', label: '引擎环境', level: 'missing', detail: '尚未初始化', fix: '点「初始化环境」' }],
        paths: { venvDir: '/v', workRoot: '/w', engineDir: '/e' },
      }),
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/smoke')!.handler(makeReq(), res as never);
    const { jobId } = parse(res) as { jobId: string };
    await settle();
    const log = bridge.jobs.get(jobId)!.lines.join('\n');
    expect(log).toContain('引擎未就绪');
    // And it must not have spawned the rehearsal at all.
    expect(log).not.toContain('开始离线演练');
  })

  it('smoke streams the rehearsal steps and the not-covered list', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/smoke')!.handler(makeReq(), res as never);
    const { jobId } = parse(res) as { jobId: string };
    await settle();
    const job = bridge.jobs.get(jobId)!;
    const log = job.lines.join('\n');
    expect(log).toContain('开始离线演练');
    expect(log).toContain('OK   prepare');
    // Claiming success without saying what was NOT tested is the failure mode
    // this list exists to prevent.
    expect(log).toContain('需要真凭据');
    expect(job.ok).toBe(true);
  })

  it('install-ego refuses a pnpm flag posing as a version', async () => {
    // 路由把 body.version 原样交给 bridge;bridge 负责校验。这里断言路由确实把它
    // 传了下去 —— 曾经 splitSpec 会把这个字符串整串当成包名塞进 `pnpm add`。
    let seen: unknown;
    const bridge = makeBridge({
      installEgo: async (options: { version?: string }) => {
        seen = options.version;
        return { ok: false, steps: [], error: '版本号只能是 semver 或范围写法' };
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/install-ego')!.handler(
      makeReq({ body: { version: '--registry=http://evil.example' } }),
      res as never,
    );
    const { jobId } = parse(res) as { jobId: string };
    await settle();
    expect(seen).toBe('--registry=http://evil.example');
    expect(bridge.jobs.get(jobId)!.lines.join('\n')).toContain('semver');
    expect(bridge.jobs.get(jobId)!.ok).toBe(false);
  })

  it('leaderboard requires a slug instead of calling the engine with an empty one', async () => {
    let called = 0;
    const bridge = makeBridge({
      leaderboard: async () => {
        called += 1;
        return { ok: true };
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/leaderboard')!.handler(makeReq({ body: {} }), res as never);
    expect(called).toBe(0);
    expect(res.statusCode).toBe(400);
  })

  it('leaderboard rejects a slug that would cross a path or look like a flag', async () => {
    let called = 0;
    const bridge = makeBridge({
      leaderboard: async () => {
        called += 1;
        return { ok: true };
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    for (const slug of ['../../etc', '--refresh', 'a/b', '   ']) {
      const res = makeRes();
      await routes.get('/api/yuan-kaggle/leaderboard')!.handler(makeReq({ body: { slug } }), res as never);
      expect(res.statusCode).toBe(400);
    }
    expect(called).toBe(0);
  })

  it('leaderboard passes the slug through and returns the payload as-is', async () => {
    let seen = '';
    const bridge = makeBridge({
      leaderboard: async (slug: string) => {
        seen = slug;
        return { ok: true, team_count: 42, source: 'kaggle-cli' };
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/leaderboard')!.handler(
      makeReq({ body: { slug: '  titanic  ', top: 5 } }),
      res as never,
    );
    expect(seen).toBe('titanic');
    expect(parse(res)).toMatchObject({ ok: true, team_count: 42 });
  })

  it('install-skill hands back the command instead of cloning silently', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/install-skill')!.handler(makeReq(), res as never);
    const body = parse(res);
    expect(body.ok).toBe(true);
    expect(body.configured).toBe(false);
    expect(String(body.command)).toContain('git clone');
  })

  it('job routes 404 for an unknown id', async () => {
    registerRoutes(register, makeBridge(), HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/job')!.handler(
      makeReq({ method: 'GET', url: '/api/yuan-kaggle/job?id=nope' }),
      res as never,
    );
    expect(res.statusCode).toBe(404);
    expect(parse(res)).toMatchObject({ ok: false });
  })

  it('job route returns incremental lines', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const job = bridge.jobs.start('probe');
    job.push('line one');
    job.push('line two');
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/job')!.handler(
      makeReq({ method: 'GET', url: `/api/yuan-kaggle/job?id=${job.id}&offset=1` }),
      res as never,
    );
    const body = parse(res) as { lines: string[]; nextOffset: number };
    expect(body.lines).toEqual(['line two']);
    expect(body.nextOffset).toBe(2);
  })

  it('job cancel is idempotent and reports whether it did anything', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const job = bridge.jobs.start('long');
    const route = routes.get('/api/yuan-kaggle/job/cancel')!;

    const first = makeRes();
    await route.handler(makeReq({ body: { id: job.id } }), first as never);
    expect(parse(first)).toMatchObject({ ok: true, cancelled: true });

    const second = makeRes();
    await route.handler(makeReq({ body: { id: job.id } }), second as never);
    expect(parse(second)).toMatchObject({ ok: true, cancelled: false });
  })

  it('job route stops answering for a finished job once its linger window has passed', async () => {
    let clock = 0
    const board = createJobBoard(() => clock)
    const bridge = makeBridge({ jobs: board })
    registerRoutes(register, bridge, HOST_STUB)
    const job = board.start('probe')
    job.push('old line')
    job.finish(true)
    clock += 16 * 60 * 1000
    const res = makeRes()
    await routes.get('/api/yuan-kaggle/job')!.handler(
      makeReq({ method: 'GET', url: `/api/yuan-kaggle/job?id=${job.id}` }),
      res as never,
    )
    expect(res.statusCode).toBe(404)
    expect(parse(res)).toMatchObject({ ok: false })
  })

  it('a handler that throws answers 5xx, not a success envelope', async () => {
    const bridge = makeBridge({
      status: async () => {
        throw new Error('boom');
      },
    });
    registerRoutes(register, bridge, HOST_STUB);
    const res = makeRes();
    await routes.get('/api/yuan-kaggle/status')!.handler(makeReq(), res as never);
    // 200 + ok:false 会让「把信封当结果」的调用方把失败读成成功。
    expect(res.statusCode).toBe(500);
    expect(parse(res)).toMatchObject({ ok: false, error: 'boom' });
  })

  it('an oversized body answers 413 instead of pretending it was empty', async () => {
    const bridge = makeBridge();
    registerRoutes(register, bridge, HOST_STUB);
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    const request = {
      method: 'POST',
      url: '/',
      headers: { host: HOST, cookie: signedCookie() },
      on(event: string, listener: (...args: unknown[]) => void) {
        (listeners[event] ??= []).push(listener);
      },
    };
    const res = makeRes();
    const promise = routes.get('/api/yuan-kaggle/setup')!.handler(request as never, res as never);
    // 鉴权是异步的（要读 credentials + 验签），监听器是在那之后才挂上的。
    // 同步 push 会推给一个还没挂监听器的流，测试就只能等读超时 —— 于是它测的
    // 会变成「5 秒后返回空对象」，而不是「超限被拒」。
    await settle(0);
    listeners.data?.forEach((fn) => fn('x'.repeat(64_001)));
    listeners.end?.forEach((fn) => fn());
    await promise;
    expect(res.statusCode).toBe(413);
    expect(parse(res)).toMatchObject({ ok: false, code: 'body-too-large' });
  })
})