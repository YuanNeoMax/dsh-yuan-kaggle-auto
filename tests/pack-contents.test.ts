import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/**
 * 真正检查**打进 tarball 的内容**。
 *
 * ## 为什么单靠 `files` 数组不够
 *
 * `manifest.test.ts` 里那条 `ships every file the runtime actually reads`
 * 只比对 `files` 数组里的**字符串**：写了 `engine/kauto/*.py` 就算通过。
 * 而 `every publish pattern actually matches files on disk` 又只证明
 * 文件在磁盘上 —— 两者加起来仍然不能回答"用户装到的包里到底有什么"。
 *
 * 实测过这件事：把 `engine/fixtures/**` 从 `files` 里删掉，
 * 上面两条测试**全都还是绿的**，而 `npm pack` 已经不含夹具了 ——
 * 「跑通演练」会在每个全新安装上失败，且只在用户那边失败。
 *
 * 所以这里直接跑 `npm pack --dry-run` 读它的输出。这是唯一能证明
 * "发布物是完整的"的方式：npm 自己的文件选择逻辑说了算，不是我们的猜测。
 *
 * `--dry-run` 只列清单、不写 tarball，可以安全地在测试里跑。
 */

const root = join(import.meta.dirname, '..')

interface PackResult {
  files: string[]
  totalFiles: number
}

function runPack(): PackResult {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: root,
    encoding: 'utf8',
    // npm 会往 stderr 写进度；JSON 在 stdout。
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
    shell: process.platform === 'win32',
  }) as string
  // `prepare` 会在 pack 之前跑一次完整构建，它的进度行也带方括号（`[12:34]`），
  // 所以不能只找第一个 '['。真正的清单是某一行以 '[' 开头的那段 —— 从后往前试。
  const starts: number[] = []
  for (let i = raw.indexOf('\n['); i >= 0; i = raw.indexOf('\n[', i + 2)) starts.push(i + 1)
  if (raw.startsWith('[')) starts.push(0)
  let parsed: Array<{ files: Array<{ path: string }>; entryCount?: number }> | undefined
  for (const start of starts.reverse()) {
    try {
      parsed = JSON.parse(raw.slice(start)) as typeof parsed
      break
    } catch {
      // 构建日志里的方括号，继续往前找。
    }
  }
  if (!parsed) throw new Error(`npm pack printed no JSON manifest:\n${raw.slice(-500)}`)
  const entry = parsed[0]
  const files = (entry?.files ?? []).map((f) => f.path.replace(/\\/g, '/'))
  return { files, totalFiles: entry?.entryCount ?? files.length }
}

describe('the published tarball actually contains what the runtime needs', () => {
  let pack: PackResult

  beforeAll(() => {
    pack = runPack()
  }, 150_000)

  it('packs a plausible number of files', () => {
    // A regression that drops a whole directory shows up here first.
    // 152 today (24 engine modules + ~60 engine tests + fixtures + docs).
    expect(pack.totalFiles).toBeGreaterThan(120)
    expect(pack.files.length).toBeGreaterThan(120)
  })

  it('ships no run artefacts from engine/work', () => {
    // `files` used to list `engine/work/**`, so every published tarball carried
    // this machine's competition data: 406 files of train/valid/test CSV and
    // .npy out of a 417-file package, 1.0 MB tarball, 3.2 MB unpacked. The
    // engine creates that directory at runtime; nothing there is a source file.
    const artefacts = pack.files.filter((p) => p.startsWith('engine/work/'))
    expect(artefacts, `run artefacts leaked: ${artefacts.slice(0, 5).join(', ')}`).toEqual([])
  })

  it('ships the declaration files the exports map points at', () => {
    // package.json names `./lib/types/index.d.ts` and
    // `./lib/types/client/index.d.ts` as the type entries for both bundles.
    // With dts:false and no tsc step those paths did not exist at all, so a TS
    // consumer resolved the package to an implicit `any`.
    for (const required of ['lib/types/index.d.ts', 'lib/types/client/index.d.ts']) {
      expect(pack.files, `missing from tarball: ${required}`).toContain(required)
    }
  })

  it('includes both bundles and both manifest files', () => {
    for (const required of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'dsh-plugin.json']) {
      expect(pack.files, `missing from tarball: ${required}`).toContain(required)
    }
  })

  it('includes the whole engine source', () => {
    const modules = pack.files.filter((p) => /^engine\/kauto\/[^/]+\.py$/.test(p))
    // 24 today. A floor rather than an equality so adding modules is free,
    // while losing one shows up as a smaller number.
    expect(modules.length, `engine modules in tarball: ${modules.length}`).toBeGreaterThanOrEqual(20)
  })

  it('includes every engine test script', () => {
    const tests = pack.files.filter((p) => /^engine\/tests\/[^/]+\.py$/.test(p))
    expect(tests.length).toBeGreaterThanOrEqual(50)
    // The runner itself must travel too, or the shipped tests cannot be run.
    expect(pack.files).toContain('engine/run_all_tests.py')
  })

  it('includes the fixture the offline rehearsal reads', () => {
    // This is the assertion the `files`-array check could not make.
    // `kauto smoke` defaults to fixtures/demo-comp; without it the panel's
    // 「跑通演练」 fails on every fresh install.
    for (const file of ['train.csv', 'test.csv', 'sample_submission.csv']) {
      expect(pack.files, `fixture missing from tarball: ${file}`).toContain(
        `engine/fixtures/demo-comp/${file}`,
      )
    }
  })

  it('includes the dependency lock file', () => {
    // The setup step pip-installs from this exact file; without it a fresh
    // install has no dependency list at all.
    expect(pack.files).toContain('engine/requirements.lock.txt')
  })

  it('includes the docs users are told to read', () => {
    for (const doc of ['README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      expect(pack.files).toContain(doc)
    }
  })

  it('carries no bytecode caches or scratch directories', () => {
    const noise = pack.files.filter(
      (p) => p.includes('__pycache__') || p.includes('.tmp-') || p.endsWith('.pyc'),
    )
    expect(noise, `unwanted entries: ${noise.slice(0, 5).join(', ')}`).toEqual([])
  })

  it('carries no absolute paths from the packing machine', () => {
    // A tarball that bakes in `C:\\Users\\...` is both a leak and a bug: the
    // fixture meta files used to contain exactly that (fixed by relocating
    // `work_dir` at load time, and by shipping them without it).
    const suspicious = pack.files.filter((p) => /^[A-Za-z]:/.test(p) || p.includes('..'))
    expect(suspicious).toEqual([])
  })
})
