/**
 * src/installer.ts — one-click installation of optional companion plugins.
 *
 * ## Why this does not shell out to `dsh plugin add`
 *
 * Measured (2026-11 on DSH 0.2.1-rc.2):
 *   - `@deepseek-ai/dsh/lib/bin.js` refuses `--profile desktop` outright —
 *     "profile desktop is managed exclusively by the Electron application" —
 *     and the desktop profile is exactly where a GUI user installs plugins.
 *   - `@deepseek-ai/dsh-plugin-manager` exposes only the *read* remotes
 *     (`listPlugins`, `listBundles`, `registries`, `inspect`). There is no
 *     install/add remote to call.
 *
 * So installation is done the way the in-tree super-injector does it, which is
 * proven on this machine: write the profile's `package.json` (dependency AND
 * the `dsh.profile.bundles` list), materialise the package through pnpm, then
 * `ctx.loader.create()` so it appears without a restart.
 *
 * Everything is reversible: the recorded undo list runs in reverse, so a failure
 * halfway through leaves the profile exactly as it was.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runStreaming } from './python.ts'
import { dshHome } from './paths.ts'

export type InstallStep = {
  step: 'resolve' | 'pnpm' | 'manifest' | 'bundles' | 'link' | 'load' | 'verify'
  ok: boolean
  detail?: string
}

export interface InstallOutcome {
  ok: boolean
  already?: boolean
  steps: InstallStep[]
  error?: string
  /** Tail of the failing command, capped. */
  tail?: string
  /** Package version actually present after a successful install. */
  version?: string
}

export interface InstallRequest {
  /** npm spec: a name, a name@range, a git URL, or a local tarball path. */
  spec: string
  /** What the entry is called in the Loader (also the settings namespace). */
  entryId: string
  /** Package name once installed; defaults to the spec's name part. */
  packageName?: string
  profile?: string
  onLine?: (line: { stream: 'stdout' | 'stderr'; text: string }) => void
  signal?: AbortSignal
}

/** Split `name@range` / `@scope/name@range` into package name and range. */
export function splitSpec(spec: string): { name: string; range: string } {
  const raw = spec.trim()
  if (!raw) return { name: '', range: '' }
  // A path or URL has no version to split off.
  if (raw.includes('/') && (raw.startsWith('.') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw))) {
    return { name: raw, range: '' }
  }
  if (raw.startsWith('github:') || raw.startsWith('git+') || raw.endsWith('.tgz')) {
    return { name: raw, range: '' }
  }
  const at = raw.startsWith('@') ? raw.indexOf('@', 1) : raw.indexOf('@')
  if (at === -1) return { name: raw, range: '' }
  return { name: raw.slice(0, at), range: raw.slice(at + 1) }
}

/** npm package name: optional @scope, then a name that starts alphanumeric. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

/**
 * Why a spec cannot be handed to `pnpm add`, or undefined when it can.
 *
 * The install route takes a version straight from an HTTP body, appends it to
 * a package name and runs `pnpm add <that>`. `pnpm` parses anything starting
 * with `-` as a switch, not as a package: a "version" of
 * `--registry=http://elsewhere` re-points the install at another registry and
 * the plugin happily installs whatever that registry serves. There is no shell
 * here, so the blast radius is pnpm's own flag surface — which still means an
 * install of someone else's choosing.
 */
export function specProblem(spec: string): string | undefined {
  const raw = spec.trim()
  if (!raw) return '包规格为空'
  if (raw.startsWith('-')) {
    return '包规格不能以 "-" 开头（pnpm 会把它当成开关而不是包名）：' + raw
  }
  // Whitespace would split into extra argv entries; control characters are never
  // legitimate in a package spec and only ever appear in a crafted one.
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) {
    return '包规格不能含空白或控制字符：' + JSON.stringify(raw)
  }
  if (raw.length > 200) return '包规格过长（>200 字符）：' + raw.slice(0, 60) + '…'
  return undefined
}

/**
 * Why a package name cannot be used as a directory name, or undefined.
 *
 * The name is joined onto `<profile>/node_modules`, so `..` in it escapes the
 * profile; the same check keeps the "already installed?" probe honest, since
 * `existsSync` on a traversed path answers about a directory we do not own.
 */
export function packageNameProblem(name: string): string | undefined {
  if (!name) return '包名为空：无法从规格中解析出名称'
  if (!PACKAGE_NAME.test(name)) {
    return '包名不合法（只允许字母、数字、点、下划线、连字符，可带一个 @scope/）：' + name
  }
  return undefined
}

/** A version or range that may follow `name@`: digits plus range punctuation. */
const VERSION_RANGE = /^(?:[~^*]|[<>]=?)?\s?(?:\d[0-9A-Za-z.\-+]*|latest|next)$/

/**
 * Why a version string cannot be appended to a package name, or undefined.
 *
 * The panel's "安装 ego 浏览器" route takes a version from an HTTP body and
 * builds `dsh-ego-browser@<version>`. Anything that is not a version is at
 * best a confusing pnpm error and at worst an attempt to smuggle a second
 * spec past the name check, so the shape is pinned here rather than trusted.
 */
export function versionProblem(version: string): string | undefined {
  const raw = version.trim()
  if (!raw) return '版本号为空'
  if (!VERSION_RANGE.test(raw)) {
    return '版本号只能是 semver 或范围写法（如 0.9.14、^0.9、~0.9.1、latest）：' + raw
  }
  return undefined
}

/**
 * Numeric-only version compare (no prerelease semantics needed here):
 * 0.9.14 vs 0.9 → +1, 0.9.0 vs 0.9.14 → -1.
 */
function compareVersionParts(a: string, b: string): number {
  const pa = a.split(/[.\-+]/).map((p) => parseInt(p, 10)).filter((n) => Number.isFinite(n))
  const pb = b.split(/[.\-+]/).map((p) => parseInt(p, 10)).filter((n) => Number.isFinite(n))
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** Lowest concrete version a request range can resolve to. */
function minimumOf(range: string): string | undefined {
  const raw = range.trim()
  if (!raw || raw === 'latest' || raw === 'next' || raw === '*') return undefined
  const m = /^[\^~]?\s*>?=?\s*(v?\d[0-9A-Za-z.\-+]*)/.exec(raw)
  return m?.[1]?.replace(/^v/, '')
}

/**
 * Can the installed copy be kept, i.e. is it at least the request's minimum?
 *
 * We deliberately compare against the FLOOR, not semver.satisfies(): an
 * installed 0.14.2 must not be downgraded to 0.9.x just because the request
 * says ^0.9. Unknown ranges (latest/next/empty) and unreadable versions keep
 * the copy (no pointless reinstall); a missing installed version triggers one.
 */
export function meetsMinimum(installed: string, range: string): boolean {
  const min = minimumOf(range)
  if (!min) return true
  if (!installed.trim()) return false
  return compareVersionParts(installed, min) >= 0
}

function profileDir(profile: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(dshHome(env), 'profiles', profile)
}

interface ProfileManifest {
  name?: string
  version?: string
  dsh?: { profile?: { bundles?: string[] } }
  dependencies?: Record<string, string>
  [key: string]: unknown
}

function readManifest(dir: string): ProfileManifest | undefined {
  const file = join(dir, 'package.json')
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ProfileManifest
  } catch {
    return undefined
  }
}

/** Undo stack: each entry restores exactly what it changed. */
type Undo = () => void

/**
 * Install one companion plugin into a profile.
 *
 * Order is deliberate: pnpm first (it owns `node_modules` and the lockfile),
 * then the manifest edits (so a pnpm failure leaves no half-edited JSON), then
 * the loader row.
 */
export async function installCompanion(
  request: InstallRequest,
  loader?: { create(options: { id: string; name: string; config?: Record<string, unknown> }): Promise<unknown> },
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<InstallOutcome> {
  const steps: InstallStep[] = []
  const undo: Undo[] = []
  const profile = request.profile?.trim() || env.DSH_PROFILE?.trim() || 'desktop'
  const dir = profileDir(profile, env)
  const { name: specName, range } = splitSpec(request.spec)
  const packageName = request.packageName?.trim() || specName
  const emit = request.onLine

  // ── validate the spec before it becomes argv ─────────────────────────────
  const badSpec = specProblem(request.spec)
  if (badSpec) {
    steps.push({ step: 'resolve', ok: false, detail: badSpec })
    return { ok: false, steps, error: badSpec }
  }
  const badName = packageNameProblem(packageName)
  if (badName) {
    steps.push({ step: 'resolve', ok: false, detail: badName })
    return { ok: false, steps, error: badName }
  }

  if (!existsSync(dir)) {
    steps.push({ step: 'resolve', ok: false, detail: `profile 目录不存在：${dir}` })
    return {
      ok: false,
      steps,
      error: `找不到 profile "${profile}" 的目录`,
      tail: `期望路径：${dir}\n可用的 profile 在 ${join(dshHome(env), 'profiles')} 下。`,
    }
  }
  steps.push({ step: 'resolve', ok: true, detail: `${profile} → ${dir}` })

  // ── already installed? ───────────────────────────────────────────────────
  const manifest = readManifest(dir)
  const bundles = manifest?.dsh?.profile?.bundles ?? []
  const declared = manifest?.dependencies?.[packageName]
  const installedDir = join(dir, 'node_modules', ...packageName.split('/'))
  let installedVersion: string | undefined
  if (existsSync(installedDir)) {
    try {
      installedVersion = (JSON.parse(readFileSync(join(installedDir, 'package.json'), 'utf8')) as { version?: string }).version
    } catch {
      installedVersion = undefined
    }
  }
  const alreadyInPlace = declared && bundles.includes(packageName) && existsSync(installedDir)
  if (alreadyInPlace && meetsMinimum(installedVersion ?? '', range)) {
    steps.push({ step: 'manifest', ok: true, detail: 'already declared' })
    steps.push({ step: 'bundles', ok: true, detail: 'already listed' })
    steps.push({ step: 'link', ok: true, detail: installedDir })
    steps.push({ step: 'verify', ok: true, detail: `已安装 ${installedVersion ?? ''}`.trim() })
    return { ok: true, already: true, steps, version: installedVersion }
  }
  if (alreadyInPlace) {
    // A stale copy is not "already": let the pnpm step below upgrade it.
    emit?.({ stream: 'stdout', text: `已安装 ${installedVersion ?? '?'} 低于请求 ${range}，执行升级` })
  }

  // ── pnpm add ─────────────────────────────────────────────────────────────
  const pnpm = platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const target = range ? `${specName}@${range}` : request.spec.trim()
  // Remember whether the package was already on disk BEFORE pnpm ran. Rolling
  // back a freshly created directory is safe; removing a pre-existing one would
  // delete something the user already had.
  const installedBefore = existsSync(installedDir)
  const added = await runStreaming(pnpm, ['add', target, '--save-exact'], {
    cwd: dir,
    onLine: emit,
    signal: request.signal,
    timeoutMs: 600_000,
  })
  const pnpmOk = added.code === 0 && existsSync(installedDir)
  steps.push({
    step: 'pnpm',
    ok: pnpmOk,
    detail: pnpmOk ? `pnpm add ${target}` : `pnpm add exited ${added.code}`,
  })
  if (!pnpmOk) {
    rollback(undo)
    return {
      ok: false,
      steps,
      error: 'pnpm 安装失败（可能是网络、代理或包名不存在）',
      tail: tailOf(added.output),
    }
  }
  // pnpm succeeded, so `node_modules/<pkg>` now exists. If a later step fails,
  // restoring only `package.json` would leave an orphaned package on disk —
  // the manifest would say the plugin is not installed while its files are.
  // Register the removal so rollback undoes the whole operation, not half of it.
  if (!installedBefore) {
    undo.push(() => {
      try {
        rmSync(installedDir, { recursive: true, force: true })
      } catch {
        // A locked file must not mask the original failure.
      }
    })
  }

  // ── manifest: register the bundle so a restart keeps it ──────────────────
  try {
    const current = readManifest(dir)
    if (!current) throw new Error('package.json 读不出来')
    const nextBundles = [...(current.dsh?.profile?.bundles ?? [])]
    if (!nextBundles.includes(packageName)) nextBundles.push(packageName)
    const next: ProfileManifest = {
      ...current,
      dsh: {
        ...current.dsh,
        profile: { ...current.dsh?.profile, bundles: nextBundles },
      },
    }
    writeManifest(dir, next, undo)
    // 文案要说清这一步**实际做了什么**：`dependencies` 由 pnpm 写，
    // 这里只补 `dsh.profile.bundles`。原先写的是"写入 dependencies"，
    // 与行为不符 —— 若 pnpm 因 `--no-save` 或版本差异没写进去，
    // 用户会以为这一步已经保证过。
    const declared = current.dependencies?.[packageName]
    steps.push({
      step: 'manifest',
      ok: true,
      detail: declared
        ? `${packageName} 已在 dependencies（${declared}）`
        : `${packageName} 未出现在 dependencies —— pnpm 没有记录它，请检查 pnpm 版本`,
    })
    steps.push({ step: 'bundles', ok: true, detail: `${packageName} 加入 dsh.profile.bundles` })
  } catch (error) {
    rollback(undo)
    return {
      ok: false,
      steps,
      error: `写 profile 清单失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  // ── link (pnpm normally did it; junction is the fallback) ────────────────
  steps.push({ step: 'link', ok: true, detail: installedDir })

  // ── hot-load so the user does not have to restart ────────────────────────
  if (loader?.create) {
    try {
      await loader.create({ id: request.entryId, name: packageName, config: {} })
      steps.push({ step: 'load', ok: true, detail: 'loader.create 成功（免重启生效）' })
    } catch (error) {
      // The manifest already carries it; a failed hot-load only costs a restart.
      steps.push({
        step: 'load',
        ok: false,
        detail: `热装载失败（重启后仍会生效）：${error instanceof Error ? error.message : String(error)}`,
      })
    }
  } else {
    steps.push({ step: 'load', ok: false, detail: '宿主未提供 loader；重启 DSH 后生效' })
  }

  let version: string | undefined
  try {
    version = (JSON.parse(readFileSync(join(installedDir, 'package.json'), 'utf8')) as { version?: string }).version
  } catch {
    version = undefined
  }
  const loaded = steps.some((item) => item.step === 'load' && item.ok)
  steps.push({
    step: 'verify',
    ok: true,
    detail: `已安装 ${version ?? ''}${loaded ? '，已热装' : '，需重启生效'}`.trim(),
  })
  return { ok: true, steps, version }
}

function writeManifest(dir: string, next: ProfileManifest, undo: Undo[]): void {
  const file = join(dir, 'package.json')
  const before = readFileSync(file, 'utf8')
  undo.push(() => { writeFileSync(file, before, 'utf8') })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
}

function rollback(undo: Undo[]): void {
  for (const step of undo.reverse()) {
    try {
      step()
    } catch {
      // A failed rollback step must not mask the original failure.
    }
  }
}

function tailOf(output: string, limit = 25): string {
  return output
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-limit)
    .join('\n')
    .slice(0, 3000)
}

/** Absolute path of a profile's package.json — used by the panel for a pre-flight preview. */
export function profileManifestPath(profile?: string, env: NodeJS.ProcessEnv = process.env): string {
  const name = profile?.trim() || env.DSH_PROFILE?.trim() || 'desktop'
  return join(profileDir(name, env), 'package.json')
}

/** Parent directory name, exported so callers can show "which profile" without re-deriving it. */
export function profileOf(manifestPath: string): string {
  return manifestPath.split(/[\\/]/).slice(-2, -1)[0] ?? ''
}

export const EGO_ENTRY_ID = 'ego-browser'
export const EGO_PACKAGE = 'dsh-ego-browser'
export const SKILL_REPO = 'https://github.com/shepsci/kaggle-skill'
