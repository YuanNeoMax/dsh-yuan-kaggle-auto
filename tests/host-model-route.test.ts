import { describe, it, expect, beforeEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { registerRoutes, HOST_MODEL_ROUTE, type RouteHost, type RouteRegister, type RouteOptions } from '../src/routes.ts'
import { cookieNameFor } from '../src/auth.ts'
import { createJobBoard } from '../src/jobs.ts'

const SECRET = Buffer.alloc(32, 9)
const HOST = '127.0.0.1:54476'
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

describe('host-model route', () => {
  let routes: Map<string, RouteOptions>
  let selection: { provider: string; model: string; reasoningEffort?: string } | undefined
  beforeEach(() => {
    const map = new Map<string, RouteOptions>()
    routes = map
    const bridge = {
      jobs: createJobBoard(),
      settings: () => ({ llmProvider: 'auto', llmModel: '', skillBridgeDir: '', requireConfirm: true }),
      status: async () => ({ ready: true, items: [] }),
      setup: async () => ({}), installEgo: async () => ({}),
      leaderboard: async () => ({}), egoAvailable: () => false, smoke: async () => ({}),
      workRoot: () => '/tmp',
      hostModel: () => selection,
    }
    const register: RouteRegister = (opts) => { map.set(opts.path, opts); return () => { map.delete(opts.path) } }
    registerRoutes(register, bridge as never, HOST_STUB)
  })
  const res = () => { const r = { statusCode: 200, headers: {} as Record<string, string>, body: '',
    setHeader(n: string, v: string) { r.headers[n.toLowerCase()] = v },
    end(b?: string) { r.body = b ?? '' } }; return r }
  const req = () => ({ url: HOST_MODEL_ROUTE, headers: { host: HOST, cookie: cookie() } })

  it('returns the live input-box selection', async () => {
    selection = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
    const r = res()
    await routes.get(HOST_MODEL_ROUTE)!.handler(req() as never, r as never)
    expect(r.statusCode).toBe(200)
    const payload = JSON.parse(r.body)
    expect(payload.ok).toBe(true)
    expect(payload.selection).toEqual(selection)
  })

  it('returns selection:null when the host has no service', async () => {
    selection = undefined
    const r = res()
    await routes.get(HOST_MODEL_ROUTE)!.handler(req() as never, r as never)
    expect(JSON.parse(r.body).selection).toBeNull()
  })

  it('is guarded (no cookie → rejected)', async () => {
    selection = { provider: 'p', model: 'm' }
    const r = res()
    await routes.get(HOST_MODEL_ROUTE)!.handler({ url: HOST_MODEL_ROUTE, headers: { host: HOST } } as never, r as never)
    expect(r.statusCode).not.toBe(200)
  })
})
