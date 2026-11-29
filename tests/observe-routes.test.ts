import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  registerRoutes, OBSERVE_ROUTE, OBSERVE_SLUGS_ROUTE,
  type RouteHost, type RouteRegister, type RouteOptions,
} from '../src/routes.ts'
import { cookieNameFor } from '../src/auth.ts'
import { createJobBoard } from '../src/jobs.ts'
import { SESSION_FILE } from '../src/observe.ts'

const SECRET = Buffer.alloc(32, 9)
const HOST = '127.0.0.1:54475'
const b64 = (v: Buffer | string): string => Buffer.from(v).toString('base64url')
const cookie = (): string => {
  const now = Date.now()
  const body = b64(JSON.stringify({ version: 1, authority: HOST, issuedAt: now, expiresAt: now + 86_400_000 }))
  return cookieNameFor(HOST) + '=v1.' + body + '.' + b64(createHmac('sha256', SECRET).update(body).digest())
}
const HOST_STUB: RouteHost = {
  credentials: { readRecord: async () => ({ kind: 'grant', payload: { version: 1, secret: b64(SECRET) } }) },
  bindHost: HOST,
}

function seed(work: string, slug = 'titanic'): void {
  const dir = join(work, slug)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'journal.json'), JSON.stringify({
    slug, nodes: [
      { id: 'n1', stage: 'draft', score: 0.6 },
      { id: 'n2', stage: 'improve', score: 0.72, code_in_archive: true },
    ],
  }))
  writeFileSync(join(dir, 'iterate.json'), JSON.stringify({
    slug, final_cv: 0.72, trials: [{ round: 1, stage: 'improve', ok: true, node: 'n2' }],
  }))
  writeFileSync(join(dir, SESSION_FILE),
    JSON.stringify({ line: 1, ts: 1000, slug, stage: 'draft', model: 'm1', prompt: 'p1', response: 'r1', seconds: 1, ok: true }) + '\n' +
    JSON.stringify({ line: 2, ts: 1002, slug, stage: 'improve', model: 'm2', prompt: 'p2', response: 'r2', seconds: 2, ok: true }) + '\n')
}

describe('observation routes', () => {
  let work: string
  let routes: Map<string, RouteOptions>
  let bridge: Record<string, unknown>

  beforeEach(() => {
    // Model the deployed layout: the engine is handed KAUTO_ROOT = dirname(workRoot)
    // and writes <KAUTO_ROOT>/work/<slug>/, so a realistic workRoot is <tmp>/work
    // and its parent is what the engine calls its root. A bare mkdtemp() as
    // workRoot described a layout nothing ever produces (the engine would have
    // written to <tmp>/work instead), which is why the routes could read the
    // wrong directory while this test stayed green.
    work = join(mkdtempSync(join(tmpdir(), 'observe-routes-')), 'work')
    mkdirSync(work, { recursive: true })
    seed(work)
    mkdirSync(join(work, 'empty-dir'))
    const routesMap = new Map<string, RouteOptions>()
    routes = routesMap
    const jobs = createJobBoard()
    bridge = {
      jobs,
      workRoot: () => work,
      settings: () => ({ llmProvider: 'auto', llmModel: '', skillBridgeDir: '', requireConfirm: true }),
      status: async () => ({ ready: true, items: [], paths: { venvDir: '/v', workRoot: work, engineDir: '/e' } }),
      setup: async () => ({ ok: true }), installEgo: async () => ({ ok: true }),
      leaderboard: async () => ({}), egoAvailable: () => false,
      smoke: async () => ({ ok: true }),
    }
    const register: RouteRegister = (opts) => { routesMap.set(opts.path, opts); return () => { routesMap.delete(opts.path) } }
    registerRoutes(register, bridge as never, HOST_STUB)
  })
  afterEach(() => { rmSync(work, { recursive: true, force: true }) })

  const res = () => {
    const r = { statusCode: 200, headers: {} as Record<string, string>, body: '',
      setHeader(n: string, v: string) { r.headers[n.toLowerCase()] = v },
      end(b?: string) { r.body = b ?? '' } }
    return r
  }
  const req = (url: string, withCookie = true) => ({
    method: 'GET', url, headers: { host: HOST, ...(withCookie ? { cookie: cookie() } : {}) },
  })
  const call = async (path: string, url: string, auth = true) => {
    const r = res()
    await routes.get(path)!.handler(req(url, auth), r)
    return { code: r.statusCode, body: JSON.parse(r.body) as Record<string, unknown> }
  }

  it('registers both observation routes', () => {
    expect(routes.has(OBSERVE_SLUGS_ROUTE)).toBe(true)
    expect(routes.has(OBSERVE_ROUTE)).toBe(true)
  })

  it('lists only competition dirs with engine artifacts', async () => {
    const out = await call(OBSERVE_SLUGS_ROUTE, OBSERVE_SLUGS_ROUTE)
    expect(out.code).toBe(200)
    expect(out.body.slugs).toEqual(['titanic'])
  })

  it('returns nodes + trials + llm events for a slug', async () => {
    const out = await call(OBSERVE_ROUTE, OBSERVE_ROUTE + '?slug=titanic')
    expect(out.code).toBe(200)
    const nodes = out.body.nodes as Array<Record<string, unknown>>
    expect(nodes.map(n => n.id)).toEqual(['n1', 'n2'])
    expect((out.body.trials as unknown[]).length).toBe(1)
    expect((out.body.events as Array<Record<string, unknown>>).map(e => e.line)).toEqual([1, 2])
  })

  it('honours since for incremental llm events', async () => {
    const out = await call(OBSERVE_ROUTE, OBSERVE_ROUTE + '?slug=titanic&since=1')
    expect((out.body.events as Array<Record<string, unknown>>).map(e => e.line)).toEqual([2])
  })

  it('rejects a slug that escapes the work root', async () => {
    const out = await call(OBSERVE_ROUTE, OBSERVE_ROUTE + '?slug=' + encodeURIComponent('../secret'))
    expect(out.code).toBe(400)
  })

  it('requires a signed session', async () => {
    const out = await call(OBSERVE_SLUGS_ROUTE, OBSERVE_SLUGS_ROUTE, false)
    expect(out.code).toBe(401)
  })
})
