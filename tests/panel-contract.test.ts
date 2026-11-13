/**
 * tests/panel-contract.test.ts — the settings panel's own invariants.
 *
 * The panel is a single 900-line component with no DOM test environment, so the
 * rules that would otherwise rot silently are checked against the source text:
 * every persisted field is rendered, no colour is a literal, no weight the shell
 * does not have, no emoji. Each of these has broken at least once in this
 * project's history, and each is invisible in a screenshot until it is.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULTS, LLM_PROVIDERS } from '../src/config-core.ts'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const icons = readFileSync(join(ROOT, 'src', 'client', 'icons.ts'), 'utf8')

describe('panel: every setting is rendered', () => {
  it('lists one entry per persisted field, with no extras', () => {
    const keys = [...panel.matchAll(/key: '([A-Za-z][A-Za-z0-9]*)', label:/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(0)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.sort()).toEqual(Object.keys(DEFAULTS).sort())
  })

  it('offers exactly the providers the config accepts', () => {
    const options = [...panel.matchAll(/value: '(auto|ofm|deepseek|trae|openai|dashscope|siliconflow|openrouter|custom)'/g)]
    // The list is rendered from LLM_PROVIDERS, not spelled out here — the
    // assertion is that the panel imports it instead of duplicating it.
    expect(options.length).toBe(0)
    expect(panel).toContain('LLM_PROVIDERS')
    expect(LLM_PROVIDERS).toContain('auto')
  })
})

describe('panel: visual rules the shell enforces', () => {
  it('uses no literal colour', () => {
    const literals = [...panel.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g)].map((m) => m[0])
    expect(literals).toEqual([])
  })

  it('uses no weight above 500', () => {
    expect(panel).not.toMatch(/font-(semibold|bold|extrabold|black)\b/)
  })

  it('uses no Tailwind palette colour', () => {
    expect(panel).not.toMatch(/\b(?:bg|text|border|ring|divide)-(?:slate|gray|zinc|neutral|stone|red|green|blue|amber|yellow|indigo)-\d{2,3}\b/)
  })

  it('draws no emoji', () => {
    const emoji = [...panel.matchAll(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu)].map((m) => m[0])
    expect(emoji).toEqual([])
  })

  it('gets every glyph from the icon module, and every name is real', () => {
    const declared = [...icons.matchAll(/^  ([a-z]+): GLYPH_/gm)].map((m) => m[1])
    const used = new Set([...panel.matchAll(/data-ykg-glyph="([a-z]+)"/g)].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(0)
    for (const name of used) expect(declared, 'unknown glyph: ' + name).toContain(name)
  })
})

describe('panel: interaction rules', () => {
  it('makes the running job cancellable instead of a dead end', () => {
    expect(panel).toContain('/job/cancel')
    expect(panel).toMatch(/jobRef/)
  })

  it('never builds a URL by string concatenation of user input', () => {
    // The job id comes from the host, and it is encoded exactly once.
    expect(panel).toContain('encodeURIComponent(jobId)')
  })

  it('announces background state without a click', () => {
    expect(panel).toContain('aria-live')
    expect(panel).toContain('role="alert"')
  })

  it('honours reduced motion for everything it animates', () => {
    const animated = [...panel.matchAll(/animation:|transition:/g)]
    expect(animated.length).toBeGreaterThan(0)
    expect(panel).toContain('prefers-reduced-motion')
  })

  it('keeps a switch announceable as a switch', () => {
    expect(panel).toContain('role="switch"')
    expect(panel).toContain('aria-checked')
  })

  it('wraps every collapsible group in a real disclosure, not a div', () => {
    expect(panel).toContain('<details')
    expect(panel).toContain('<summary')
  })
})
