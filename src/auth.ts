/**
 * src/auth.ts — what actually makes a panel request trusted.
 *
 * The previous guard only asked whether a cookie whose NAME starts with
 * `dsh-auth-` was present (src/routes.ts:86 before this file existed). That is
 * a name, not a credential: any same-machine process, browser extension or
 * DNS-rebinding page that can set a cookie for 127.0.0.1 could satisfy it, and
 * these routes can install packages and spend Kaggle quota.
 *
 * The host already issues a real credential — `@deepseek-ai/dsh-client-connection`
 * writes `dsh-auth-<base64url(sha256(host))>` whose value is
 * `v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, body))>`, with the
 * secret persisted in the credentials service under
 * `client-connection/browser-session`. That plugin mounts only `/api` itself, so
 * a route registered on another prefix (`/api/yuan-kaggle`) never reaches its
 * admission check — hence this module re-implements the verification, read-only.
 *
 * Two fences, both required:
 *   1. transport: Host must be loopback / the server's own bind address, and
 *      Origin (when present) must be the same authority — this is what stops
 *      DNS rebinding and cross-site posts;
 *   2. session: the cookie must verify against the host secret, and its
 *      `authority` / `expiresAt` must still be valid.
 *
 * Never write the secret back: `modifyRecord` on that key would rotate the
 * host's own session and log every browser out.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Mirrors @deepseek-ai/dsh-client-connection. */
export const COOKIE_PREFIX = 'dsh-auth-'
const COOKIE_PAYLOAD_VERSION = 1
const SECRET_BYTES = 32
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/

/** The credentials record the host keeps its browser-session secret in. */
export const SESSION_RECORD_KEY = 'client-connection/browser-session'

export interface TrustOptions {
  /** Extra authorities the host was told to trust (dsh-client-connection config). */
  trustedHosts?: readonly string[]
  /** The webserver's own bind address, when it is not a loopback one. */
  bindHost?: string
  /** True when the panel is served over https (authority then includes the scheme). */
  secure?: boolean
}

type HeaderBag = Record<string, string | string[] | undefined>

/** Case-insensitive single-value header read; arrays collapse to their first entry. */
export function headerValue(headers: HeaderBag, name: string): string | undefined {
  const direct = headers[name]
  if (typeof direct === 'string') return direct
  if (Array.isArray(direct)) return direct[0]
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value[0]
  }
  return undefined
}

function encodeBase64Url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - (value.length % 4)) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

/** The cookie name the host issues for one authority (port is ignored, like the host). */
export function cookieNameFor(authority: string): string {
  return COOKIE_PREFIX + encodeBase64Url(createHash('sha256').update(authority.replace(/:[0-9]+$/u, '')).digest())
}

/** Read one cookie value out of a raw Cookie header. */
export function readCookie(rawHeader: string | undefined, name: string): string | undefined {
  if (!rawHeader) return undefined
  for (const segment of rawHeader.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1 || segment.slice(0, at).trim() !== name) continue
    return segment.slice(at + 1).trim()
  }
  return undefined
}

/** The authority this request was addressed to; https keeps the scheme, http does not. */
export function requestAuthority(headers: HeaderBag, secure: boolean): string | undefined {
  const host = headerValue(headers, 'host')
  if (host === undefined || host.trim() === '') return undefined
  try {
    const url = new URL(`${secure ? 'https:' : 'http:'}//${host.trim()}`)
    return secure ? url.origin : url.host
  } catch {
    return undefined
  }
}

export interface SessionPayload {
  /** 1 = the local index session, 2 = a /connect credential bound to an operator. */
  version: number
  authority: string
  issuedAt: number
  expiresAt: number
  /** Present on v2 only: the operator id the host published for this credential. */
  id?: string
}

/** Verify the HMAC and shape of one cookie value; undefined when anything is off. */
export function decodeSessionCookie(value: string, secret: Buffer): SessionPayload | undefined {
  const parts = value.split('.')
  const [prefix, body, encodedSignature] = parts
  if (parts.length !== 3 || (prefix !== 'v1' && prefix !== 'v2') || body === undefined || encodedSignature === undefined) {
    return undefined
  }
  const actualSignature = decodeBase64Url(encodedSignature)
  if (actualSignature === undefined) return undefined
  const expectedSignature = createHmac('sha256', secret).update(body).digest()
  if (actualSignature.byteLength !== expectedSignature.byteLength) return undefined
  if (!timingSafeEqual(actualSignature, expectedSignature)) return undefined
  const bodyBytes = decodeBase64Url(body)
  if (bodyBytes === undefined) return undefined
  let decoded: unknown
  try {
    decoded = JSON.parse(bodyBytes.toString('utf8'))
  } catch {
    return undefined
  }
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return undefined
  const record = decoded as Record<string, unknown>
  const version = record.version
  if (version !== COOKIE_PAYLOAD_VERSION && version !== 2) return undefined
  // The prefix and the payload must name the same format; a "v2." prefix over a
  // version-1 body (or the reverse) is a mismatch, not a downgrade.
  if (prefix !== `v${String(version)}`) return undefined
  if (typeof record.authority !== 'string') return undefined
  if (typeof record.issuedAt !== 'number' || !Number.isSafeInteger(record.issuedAt)) return undefined
  if (typeof record.expiresAt !== 'number' || !Number.isSafeInteger(record.expiresAt)) return undefined
  const payload: SessionPayload = {
    version,
    authority: record.authority,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
  }
  if (version === 2) {
    // Mirrors the host: a v2 credential without an operator id is not a credential.
    if (typeof record.id !== 'string' || record.id === '') return undefined
    payload.id = record.id
  }
  return payload
}

function isLoopbackHostname(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/gu, '')
  return bare === 'localhost' || bare === '::1' || /^127\./u.test(bare)
}

function parseAuthority(value: string | undefined): URL | undefined {
  if (value === undefined || value.trim() === '') return undefined
  try {
    return new URL(`http://${value.trim()}`)
  } catch {
    return undefined
  }
}

function isSameAuthorityOrigin(origin: string | undefined, hostUrl: URL): boolean {
  if (origin === undefined) return false
  if (origin.trim() === 'null') return false
  let originUrl: URL
  try {
    originUrl = new URL(origin.trim())
  } catch {
    return false
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
  return originUrl.host === hostUrl.host
}

/**
 * The transport fence: is this request addressed to us, from us?
 *
 * Deliberately independent of any cookie — it is the half that keeps working
 * even before a secret could be read, and it is what a rebinding attack fails.
 */
export function isTrustedTransport(req: { headers: HeaderBag }, options: TrustOptions = {}): boolean {
  const hostUrl = parseAuthority(headerValue(req.headers, 'host'))
  if (hostUrl === undefined) return false
  const bind = parseAuthority(options.bindHost)
  const trusted = (options.trustedHosts ?? []).some((entry) => {
    const parsed = parseAuthority(entry)
    return parsed !== undefined && parsed.host === hostUrl.host
  })
  if (!isLoopbackHostname(hostUrl.hostname) && !trusted && bind?.host !== hostUrl.host) return false
  if (headerValue(req.headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = headerValue(req.headers, 'origin')
  // No Origin means a same-origin GET or a non-browser client; the Host fence
  // above already bound the destination, so that is allowed.
  if (origin === undefined) return true
  return isSameAuthorityOrigin(origin, hostUrl)
}

/** Minimal shape of the credentials service we depend on. */
export interface CredentialReader {
  readRecord(key: string): Promise<unknown>
}

/** Read the host's browser-session secret out of the credentials service. */
export async function readSessionSecret(credentials: CredentialReader | undefined): Promise<Buffer | undefined> {
  if (!credentials) return undefined
  let record: unknown
  try {
    record = await credentials.readRecord(SESSION_RECORD_KEY)
  } catch {
    return undefined
  }
  if (record === null || typeof record !== 'object') return undefined
  const { kind, payload } = record as { kind?: unknown; payload?: unknown }
  if (kind !== 'grant') return undefined
  if (payload === null || typeof payload !== 'object') return undefined
  const secret = (payload as { secret?: unknown }).secret
  if (typeof secret !== 'string') return undefined
  const decoded = decodeBase64Url(secret)
  if (decoded === undefined || decoded.byteLength !== SECRET_BYTES) return undefined
  return decoded
}

export interface AuthorizeResult {
  ok: boolean
  /** Which fence rejected the request; only for the panel's own diagnostics. */
  reason?: 'transport' | 'no-cookie' | 'bad-cookie' | 'expired' | 'unverifiable'
}

/**
 * Full check for one panel request.
 *
 * When no secret can be read (a host without the credentials service, or a
 * unit test), the result is `unverifiable` and the caller decides: the panel
 * routes treat that as "transport fence only" and say so in the log, because a
 * loopback-only, same-origin request on a machine with no stored secret is the
 * host's own single-user case.
 *
 * Both cookie generations are accepted, deliberately. The host's own /api
 * admission does the same: v1 is the local index session, v2 is a /connect
 * credential carrying an operator id. They are signed by the same secret and
 * bound to the same authority, and a remote-API visitor's browser carries the
 * v2 one — rejecting it would have locked that user out of the panel while the
 * rest of the app kept working. What is *not* accepted is the host's stricter
 * rule for the local session (v1 only); that distinction matters for identifying
 * "the owner at the keyboard", not for proving a shared secret.
 */
export async function authorizeRequest(
  req: { headers: HeaderBag },
  options: TrustOptions & { secret?: Buffer; now?: number },
): Promise<AuthorizeResult> {
  if (!isTrustedTransport(req, options)) return { ok: false, reason: 'transport' }
  const secure = options.secure === true
  const authority = requestAuthority(req.headers, secure)
  if (authority === undefined) return { ok: false, reason: 'transport' }
  const name = cookieNameFor(authority)
  const value = readCookie(headerValue(req.headers, 'cookie'), name)
  if (value === undefined || value === '') return { ok: false, reason: 'no-cookie' }
  if (options.secret === undefined) return { ok: false, reason: 'unverifiable' }
  const payload = decodeSessionCookie(value, options.secret)
  if (payload === undefined) return { ok: false, reason: 'bad-cookie' }
  if (payload.authority !== authority) return { ok: false, reason: 'bad-cookie' }
  const now = options.now ?? Date.now()
  if (payload.issuedAt > now || payload.expiresAt <= now || payload.expiresAt <= payload.issuedAt) {
    return { ok: false, reason: 'expired' }
  }
  return { ok: true }
}

/**
 * Structural-only check, kept for callers that have no credentials service.
 *
 * It is the transport fence plus "a session cookie exists" — never enough on a
 * host that can verify, so the routes prefer {@link authorizeRequest}.
 */
export function hasSessionCookie(req: { headers: HeaderBag }, options: TrustOptions = {}): boolean {
  if (!isTrustedTransport(req, options)) return false
  const raw = headerValue(req.headers, 'cookie')
  return typeof raw === 'string' && /(?:^|;\s*)dsh-auth-[^=]+=\S/u.test(raw)
}
/** True when a cookie value has the host's three-segment signed shape. */
export function looksSigned(value: string | undefined): boolean {
  if (value === undefined || value === '') return false
  const parts = value.split('.')
  if (parts.length !== 3) return false
  const [version, body, signature] = parts
  if (version !== 'v1' && version !== 'v2') return false
  if (body === undefined || signature === undefined) return false
  return BASE64URL_PATTERN.test(body) && BASE64URL_PATTERN.test(signature)
}

/** The exact cookie the host would have issued for this request's authority. */
export function sessionCookieFor(headers: HeaderBag, secure: boolean): string | undefined {
  const authority = requestAuthority(headers, secure)
  if (authority === undefined) return undefined
  return readCookie(headerValue(headers, 'cookie'), cookieNameFor(authority))
}

/**
 * Structural check used only when no secret is readable.
 *
 * Requires the EXACT cookie name for this authority and a signed-shaped value,
 * so a lookalike prefix no longer passes. It cannot prove the signature, which
 * is why the routes log once that they are running degraded.
 */
export function hasSignedSession(req: { headers: HeaderBag }, options: TrustOptions = {}): boolean {
  if (!isTrustedTransport(req, options)) return false
  return looksSigned(sessionCookieFor(req.headers, options.secure === true))
}
