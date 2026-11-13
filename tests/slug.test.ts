import { describe, it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSafeNode, isSafeSlug, NODE_HINT, SLUG_HINT } from '../src/slug.ts'

/**
 * The slug reaches three places that each punish a bad value differently:
 * `data/<slug>` on disk (traversal), a zip extracted there (zip slip), and
 * argv for the engine CLI (a leading `-` becomes a flag).
 *
 * These cases are the ones that mattered: each is a real shape an attacker or a
 * confused user produces, not a random string.
 */
describe('isSafeSlug', () => {
  it('accepts the shapes Kaggle actually uses', () => {
    for (const ok of [
      'titanic',
      'house-prices-advanced-regression-techniques',
      'playground-series-s4e1',
      'digit-recognizer',
      'a',
      '123',
      'spaceship-titanic',
      'ABC_123',
      'a'.repeat(80),
    ]) {
      expect(isSafeSlug(ok), ok).toBe(true)
    }
  })

  it('rejects path traversal in every spelling', () => {
    for (const bad of [
      '../../etc',
      '..',
      '.',
      '../',
      'a/../b',
      'a\\b',
      '/etc/passwd',
      'C:\\Windows',
      'work/../data',
      'sub/dir',
      '%2e%2e%2f',
    ]) {
      expect(isSafeSlug(bad), bad).toBe(false)
    }
  })

  it('rejects anything argparse would read as a switch', () => {
    for (const bad of ['--refresh', '-x', '-', '--', '--slug=titanic']) {
      expect(isSafeSlug(bad), bad).toBe(false)
    }
  })

  it('rejects the shapes a user pastes by mistake', () => {
    for (const bad of [
      'https://www.kaggle.com/competitions/titanic',
      'titanic ',
      ' titanic',
      'titanic\n',
      'titanic?tab=leaderboard',
      'titanic#rules',
      '',
      '   ',
    ]) {
      expect(isSafeSlug(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('caps the length at 80 so a slug cannot become a long path component', () => {
    expect(isSafeSlug('a'.repeat(80))).toBe(true)
    expect(isSafeSlug('a'.repeat(81))).toBe(false)
  })

  it('rejects non-strings rather than coercing them', () => {
    for (const bad of [undefined, null, 42, true, {}, [], ['titanic']] as unknown[]) {
      expect(isSafeSlug(bad), String(bad)).toBe(false)
    }
  })

  it('the hint names the grammar and gives a copyable example', () => {
    // "invalid slug" leaves the user guessing; the common real mistake is
    // pasting a URL, which does not look wrong under a bare "invalid".
    expect(SLUG_HINT).toContain('titanic')
    expect(SLUG_HINT).toMatch(/字母|数字/)
  })
})

/**
 * The same rules must hold inside the engine, because the CLI is reachable
 * without the plugin: a test can import `kauto.kapi` and call `work_dir`
 * directly. Validating only on the host side leaves that door open.
 */
/** Same probe the runtime uses: an interpreter that can import the engine deps. */
function pickPython(): string {
  const candidates = [
    process.env.KAUTO_PYTHON,
    join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'kaggle-auto', 'venv',
      process.platform === 'win32' ? 'Scripts' : 'bin',
      process.platform === 'win32' ? 'python.exe' : 'python'),
    'D:/mumu/kaggle-auto/.venv/Scripts/python.exe',
    'python3',
    'python',
  ].filter((value): value is string => typeof value === 'string' && value !== '')

  for (const candidate of candidates) {
    if ((candidate.includes('/') || candidate.includes('\\')) && !existsSync(candidate)) continue
    const probe = spawnSync(candidate, ['-c', 'import pandas, numpy, sklearn'], {
      encoding: 'utf8',
      timeout: 30_000,
    })
    if (probe.status === 0) return candidate
  }
  return ''
}

const PY = pickPython()

describe.skipIf(PY === '')('the engine enforces the same grammar', () => {
  // `kauto/__init__.py` imports prep, which imports pandas — so the engine half
  // needs the same interpreter the runtime uses, not a bare `python`. Skipped
  // (not failed) when no such interpreter exists: a checkout without a venv is
  // a normal state.
  const engine = join(import.meta.dirname, '..', 'engine')
  const python = PY

  function run(source: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'kauto-slug-'))
    const file = join(dir, 'probe.py')
    writeFileSync(file, source, 'utf8')
    return execFileSync(python, [file], {
      cwd: engine,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, PYTHONPATH: engine, PYTHONIOENCODING: 'utf-8' },
    })
  }

  it('safe_slug accepts what the host accepts and rejects the rest', () => {
    const out = run(`
import json
from kauto import kapi

good = ['titanic', 'playground-series-s4e1', 'ABC_123']
bad = ['../../etc', '--refresh', 'a/b', '', 'titanic ']
verdict = {'good': {}, 'bad': {}}
for g in good:
    try:
        verdict['good'][g] = kapi.safe_slug(g)
    except Exception as exc:
        verdict['good'][g] = 'REJECTED: ' + type(exc).__name__
for b in bad:
    try:
        verdict['bad'][b] = 'ACCEPTED: ' + repr(kapi.safe_slug(b))
    except Exception:
        verdict['bad'][b] = 'rejected'
print(json.dumps(verdict))
`)
    const verdict = JSON.parse(out.trim()) as {
      good: Record<string, string>
      bad: Record<string, string>
    }
    for (const [slug, got] of Object.entries(verdict.good)) {
      expect(got, `engine rejected a valid slug: ${slug}`).toBe(slug)
    }
    for (const [slug, got] of Object.entries(verdict.bad)) {
      expect(got, `engine accepted an invalid slug: ${slug}`).toMatch(/^rejected$/)
    }
  })

  it('work_dir refuses to build a path for an invalid slug', () => {
    const out = run(`
from kauto import kapi
try:
    kapi.work_dir('../../etc')
    print('ACCEPTED')
except Exception:
    print('rejected')
`)
    expect(out.trim()).toBe('rejected')
  })

  it('_safe_extract rejects an archive with a member outside the target', () => {
    const out = run(`
import tempfile, zipfile
from pathlib import Path
from kauto import kapi

tmp = Path(tempfile.mkdtemp(prefix='kauto-zip-'))
archive = tmp / 'evil.zip'
with zipfile.ZipFile(archive, 'w') as zf:
    zf.writestr('fine.txt', 'ok')
    zf.writestr('../../escaped.txt', 'pwned')
dest = tmp / 'dest'
dest.mkdir()
with zipfile.ZipFile(archive) as zf:
    try:
        kapi._safe_extract(zf, dest)
        print('ACCEPTED')
    except Exception as exc:
        print('rejected')
print(sorted(p.name for p in tmp.rglob('*') if p.is_file()))
`)
    // Windows 的 Python 文本模式把 \n 翻成 \r\n，先规范化再逐行断言。
    const [first, listing] = out.trim().split(/\r?\n/)
    expect(first).toBe('rejected')
    // Nothing may land outside dest — the decisive check, not the message.
    expect(listing).not.toContain('escaped.txt')
  })
})

describe('isSafeNode', () => {
  // The journal writes 12 hex chars, but restore/oof take the id from a caller
  // and the engine joins it onto 'archive/'. These are the shapes that would
  // land outside that directory or be read as an argv switch.
  it('accepts what the journal generates', () => {
    for (const ok of ['3f2a9c1b4d5e', 'n1', 'node-7', 'a', 'A_b-9', 'a'.repeat(64)]) {
      expect(isSafeNode(ok), ok).toBe(true)
    }
  })

  it('rejects a node id that walks out of the archive directory', () => {
    for (const bad of ['../../etc', '..', '.', 'a/../b', 'a\\b', '/abs', 'C:\\x', 'sub/dir', '']) {
      expect(isSafeNode(bad), bad).toBe(false)
    }
  })

  it('rejects values argparse would read as a switch', () => {
    for (const bad of ['--force', '-n', '--node=1', '-']) {
      expect(isSafeNode(bad), bad).toBe(false)
    }
  })

  it('rejects pasted whitespace and over-long ids', () => {
    expect(isSafeNode(' node1')).toBe(false)
    expect(isSafeNode('node1 ')).toBe(false)
    expect(isSafeNode('a'.repeat(65))).toBe(false)
    expect(isSafeNode(42)).toBe(false)
    expect(isSafeNode(null)).toBe(false)
  })

  it('names the grammar and where a real id can be found', () => {
    expect(NODE_HINT).toContain('journal.json')
    expect(NODE_HINT).toContain('64')
  })
})

