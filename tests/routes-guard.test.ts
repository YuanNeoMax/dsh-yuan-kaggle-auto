/**
 * tests/routes-guard.test.ts — 面板路由的两道栅栏。
 *
 * 这份文件原来测的 `isTrustedRequest` 只问「cookie 名是不是 dsh-auth- 开头」，
 * 断言 `dsh-auth-123=xyz` 通过 —— 那正是审计里的 S1，测试把缺陷锁成了期望值。
 * 现在测的是替换它的 auth.ts：transport 栅栏（Host / Origin / Sec-Fetch-Site）
 * 与 session 栅栏（真验 HMAC 签名，不只验名字）。
 *
 * 每个用例都写成「一个错误的原因也能通过」就跑不掉的形状：
 * 换 secret 签名、换 authority、把过期时间调到过去、只给名字不给签名。
 */
import { describe, it, expect } from 'vitest'
import { createHmac } from 'node:crypto'
import { BodyTooLarge, readBody } from '../src/routes.ts'
import {
  authorizeRequest,
  cookieNameFor,
  decodeSessionCookie,
  hasSignedSession,
  isTrustedTransport,
  readSessionSecret,
  type TrustOptions,
} from '../src/auth.ts'

const SECRET = Buffer.alloc(32, 7)
const OTHER = Buffer.alloc(32, 9)
const HOST = '127.0.0.1:54475'
const DAY = 86_400_000

const b64 = (value: Buffer | string): string => Buffer.from(value).toString('base64url')

function signed(authority = HOST, secret = SECRET, now = Date.now(), ttl = DAY): string {
  const body = b64(JSON.stringify({ version: 1, authority, issuedAt: now, expiresAt: now + ttl }))
  return `v1.${body}.${b64(createHmac('sha256', secret).update(body).digest())}`
}

/** A /connect credential: same secret, same authority, carries an operator id. */
function signedV2(authority = HOST, secret = SECRET, now = Date.now(), ttl = DAY, id = 'peer-1'): string {
  const body = b64(JSON.stringify({ version: 2, authority, id, issuedAt: now, expiresAt: now + ttl }))
  return `v2.${body}.${b64(createHmac('sha256', secret).update(body).digest())}`
}

/** One request carrying the cookie the host would have issued for `authority`. */
function withCookie(value: string, authority = HOST, extra: Record<string, string> = {}) {
  return { headers: { host: HOST, cookie: `${cookieNameFor(authority)}=${value}`, ...extra } }
}

const trust: TrustOptions = { bindHost: HOST }

describe('isTrustedTransport', () => {
  const req = (headers: Record<string, string>) => ({ headers })

  it('requires a Host header it can parse', () => {
    expect(isTrustedTransport(req({}), trust)).toBe(false)
    expect(isTrustedTransport(req({ host: HOST }), trust)).toBe(true)
  })

  it('accepts loopback even with no configuration', () => {
    expect(isTrustedTransport(req({ host: '127.0.0.1:1' }), {})).toBe(true)
    expect(isTrustedTransport(req({ host: 'localhost:1' }), {})).toBe(true)
  })

  it('rejects a host that is neither loopback nor ours', () => {
    expect(isTrustedTransport(req({ host: 'evil.example:80' }), trust)).toBe(false)
    expect(isTrustedTransport(req({ host: 'evil.example:80' }), { trustedHosts: ['evil.example'] })).toBe(true)
  })

  it('rejects a cross-site request even on loopback', () => {
    expect(isTrustedTransport(req({ host: HOST, 'sec-fetch-site': 'cross-site' }), trust)).toBe(false)
    expect(isTrustedTransport(req({ host: HOST, 'sec-fetch-site': 'same-origin' }), trust)).toBe(true)
  })

  it('rejects a foreign origin and an opaque one, allows our own', () => {
    expect(isTrustedTransport(req({ host: HOST, origin: 'http://evil.example' }), trust)).toBe(false)
    expect(isTrustedTransport(req({ host: HOST, origin: 'null' }), trust)).toBe(false)
    expect(isTrustedTransport(req({ host: HOST, origin: 'http://' + HOST }), trust)).toBe(true)
  })
})

describe('decodeSessionCookie', () => {
  it('round-trips a cookie we signed ourselves', () => {
    const payload = decodeSessionCookie(signed(), SECRET)
    expect(payload?.authority).toBe(HOST)
    expect(payload?.version).toBe(1)
  })

  it('rejects a signature made with another secret', () => {
    expect(decodeSessionCookie(signed(HOST, OTHER), SECRET)).toBeUndefined()
  })

  it('rejects a tampered body', () => {
    const [version, , signature] = signed().split('.')
    const forged = b64(JSON.stringify({ version: 1, authority: HOST, issuedAt: 0, expiresAt: 1e15 }))
    expect(decodeSessionCookie(`${version}.${forged}.${signature}`, SECRET)).toBeUndefined()
  })

  it('rejects the wrong number of segments and an unknown version tag', () => {
    expect(decodeSessionCookie('v1.abc', SECRET)).toBeUndefined()
    expect(decodeSessionCookie('', SECRET)).toBeUndefined()
    expect(decodeSessionCookie('v9.abc.def', SECRET)).toBeUndefined()
  })

  it('accepts a v2 credential, keeping its operator id', () => {
    const payload = decodeSessionCookie(signedV2(), SECRET)
    expect(payload?.version).toBe(2)
    expect(payload?.id).toBe('peer-1')
  })

  it('rejects a v2 payload that carries no operator id', () => {
    // 宿主同样要求：v2 没有 id 就不是凭证。
    expect(decodeSessionCookie(signedV2(HOST, SECRET, Date.now(), DAY, ''), SECRET)).toBeUndefined()
  })

  it('rejects a prefix that disagrees with the payload version', () => {
    // 用 v1 前缀包 v2 内容（或反过来）是格式错配，不是降级。
    const [, body, signature] = signedV2().split('.')
    expect(decodeSessionCookie(`v1.${body}.${signature}`, SECRET)).toBeUndefined()
    const [, v1Body, v1Signature] = signed().split('.')
    expect(decodeSessionCookie(`v2.${v1Body}.${v1Signature}`, SECRET)).toBeUndefined()
  })
})

describe('hasSignedSession', () => {
  it('a cookie with only the right NAME is not a credential', () => {
    // 这是 S1 的原缺陷：旧守卫只看 `dsh-auth-` 前缀就放行。
    const name = cookieNameFor(HOST)
    expect(hasSignedSession({ headers: { host: HOST, cookie: `${name}=xyz` } }, trust)).toBe(false)
    expect(hasSignedSession({ headers: { host: HOST, cookie: `${name}=v1.aaa` } }, trust)).toBe(false)
    expect(hasSignedSession({ headers: { host: HOST, cookie: 'dsh-auth-123=xyz' } }, trust)).toBe(false)
  })

  it('accepts the exact cookie the host would issue', () => {
    expect(hasSignedSession(withCookie(signed()), trust)).toBe(true)
  })

  it('rejects a signed cookie issued for another authority', () => {
    // NB: the cookie NAME ignores the port on purpose (same as the host), so
    // "another authority" has to mean another hostname — with only a port
    // change the name is identical and this structural check cannot tell them
    // apart; only authorizeRequest, which can verify, rejects it.
    const other = 'example.test:54475'
    const request = { headers: { host: HOST, cookie: `${cookieNameFor(other)}=${signed(other)}` } }
    expect(hasSignedSession(request, trust)).toBe(false)
  })
})

describe('authorizeRequest', () => {
  it('rejects a value signed with another secret', async () => {
    const result = await authorizeRequest(withCookie(signed(HOST, OTHER)), { ...trust, secret: SECRET })
    expect(result).toEqual({ ok: false, reason: 'bad-cookie' })
  })

  it('accepts a correctly signed, unexpired cookie', async () => {
    expect(await authorizeRequest(withCookie(signed()), { ...trust, secret: SECRET })).toEqual({ ok: true })
  })

  it('accepts a v2 credential too, so a /connect visitor keeps the panel', async () => {
    expect(await authorizeRequest(withCookie(signedV2()), { ...trust, secret: SECRET })).toEqual({ ok: true })
    // …but not one signed by another secret, and not an expired one.
    expect(await authorizeRequest(withCookie(signedV2(HOST, OTHER)), { ...trust, secret: SECRET }))
      .toEqual({ ok: false, reason: 'bad-cookie' })
    const past = Date.now() - 2 * DAY
    expect(await authorizeRequest(withCookie(signedV2(HOST, SECRET, past)), { ...trust, secret: SECRET }))
      .toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects an expired cookie', async () => {
    const past = Date.now() - 2 * DAY
    expect(await authorizeRequest(withCookie(signed(HOST, SECRET, past)), { ...trust, secret: SECRET }))
      .toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects a cookie whose authority is not the request authority', async () => {
    const other = '127.0.0.1:1'
    expect(await authorizeRequest(withCookie(signed(other), other), { ...trust, secret: SECRET }))
      .toEqual({ ok: false, reason: 'bad-cookie' })
  })

  it('says unverifiable instead of passing when there is no secret', async () => {
    expect(await authorizeRequest(withCookie(signed()), trust)).toEqual({ ok: false, reason: 'unverifiable' })
  })

  it('reports no-cookie when the right name is absent', async () => {
    expect(await authorizeRequest({ headers: { host: HOST, cookie: 'a=1' } }, { ...trust, secret: SECRET }))
      .toEqual({ ok: false, reason: 'no-cookie' })
  })

  it('reports transport when the host is not ours', async () => {
    const request = { headers: { host: 'evil.example:80', cookie: 'a=1' } }
    expect(await authorizeRequest(request, { ...trust, secret: SECRET })).toEqual({ ok: false, reason: 'transport' })
  })
})

describe('readSessionSecret', () => {
  const reader = (record: unknown) => ({ readRecord: async () => record })

  it('decodes the stored 32-byte secret', async () => {
    const secret = await readSessionSecret(reader({ kind: 'grant', payload: { version: 1, secret: b64(SECRET) } }));
    expect(secret?.equals(SECRET)).toBe(true)
  })

  it('returns undefined for a record of the wrong shape', async () => {
    expect(await readSessionSecret(undefined)).toBeUndefined()
    expect(await readSessionSecret(reader({ kind: 'key', payload: { secret: b64(SECRET) } }))).toBeUndefined()
    expect(await readSessionSecret(reader({ kind: 'grant' }))).toBeUndefined()
    expect(await readSessionSecret(reader({ kind: 'grant', payload: { secret: 42 } }))).toBeUndefined()
    // 长度不对：不是 32 字节就当作读不到，而不是拿它去验签。
    // （payload.version 不参与判定 —— 与宿主的 canonicalSecret 一致，只要
    //  kind 是 grant 且解码出 32 字节。版本段是 cookie 值的事，不是 secret 的。）
    expect(await readSessionSecret(reader({ kind: 'grant', payload: { version: 2, secret: b64(SECRET) } }))).toEqual(SECRET)
    expect(await readSessionSecret(reader({ kind: 'grant', payload: { version: 1, secret: b64(Buffer.alloc(16)) } }))).toBeUndefined()
  })

  it('swallows a throwing credentials service', async () => {
    const broken = { readRecord: async () => { throw new Error('no store') } }
    expect(await readSessionSecret(broken)).toBeUndefined()
  })
})

describe('readBody', () => {
  function stream(chunks: string[]) {
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {}
    const request = {
      headers: {},
      on(event: string, listener: (...args: unknown[]) => void) {
        (listeners[event] ??= []).push(listener)
      },
    }
    const push = (): void => {
      chunks.forEach((chunk) => listeners.data?.forEach((fn) => fn(chunk)))
      listeners.end?.forEach((fn) => fn())
    }
    return { request: request as never, push }
  }

  it('passes through an already-parsed body', async () => {
    const request = { headers: {}, body: { force: true } } as never
    expect(await readBody(request)).toEqual({ force: true })
  })

  it('parses a streamed JSON body', async () => {
    const { request, push } = stream(['{"version":"^0.9"}'])
    const promise = readBody(request)
    push()
    expect(await promise).toEqual({ version: '^0.9' })
  })

  it('falls back to an empty object for malformed JSON', async () => {
    const { request, push } = stream(['not json'])
    const promise = readBody(request)
    push()
    expect(await promise).toEqual({})
  })

  it('resolves empty when there is no stream to read', async () => {
    expect(await readBody({ headers: {} } as never)).toEqual({})
  })

  it('rejects instead of silently truncating past the 64KB limit', async () => {
    // 旧实现 slice 到 64KB 再 parse，必然失败 -> 返回 {}，
    // 调用方看到的是「你没发任何东西」而不是「你发多了」。
    const { request, push } = stream(['x'.repeat(64_001)])
    const promise = readBody(request)
    push()
    await expect(promise).rejects.toBeInstanceOf(BodyTooLarge)
  })

  it('rejects a stream that breaks mid-body instead of reporting an empty body', async () => {
    // 半个 JSON 不能当成「你没发任何东西」：那是两种不同的失败。
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {}
    const request = {
      headers: {},
      on(event: string, listener: (...args: unknown[]) => void) {
        (listeners[event] ??= []).push(listener)
      },
    }
    const promise = readBody(request as never)
    listeners.data?.forEach((fn) => fn('{"slug":'))
    listeners.error?.forEach((fn) => fn(new Error('ECONNRESET')))
    await expect(promise).rejects.toThrow('ECONNRESET')
  })
})