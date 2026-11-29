/**
 * tests/ui-no-white-bg.test.ts — the host gives native <button> a white/grey
 * fill. Every quiet control must force a transparent background via injected
 * CSS; only primary-filled controls keep a background (user m02297).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))

describe('panel: no white button backgrounds', () => {
  it('forces transparent backgrounds for tabs, cards and quiet buttons in CSS', () => {
    for (const hook of ['data-ykg-tab', 'data-ykg-card', 'data-ykg-quiet']) {
      const sel = hook === 'data-ykg-quiet' ? '\\[data-ykg-quiet="true"\\]' : '\\[' + hook + '\\]'
      expect(css, 'missing transparent rule for ' + hook).toMatch(new RegExp(sel + '[^{]*\\{[^}]*background:transparent'))
    }
  })
  it('marks non-primary buttons as quiet while keeping primary filled', () => {
    expect(panel).toContain('data-ykg-quiet={variant !== \'primary\'}')
  })
  it('clears native button frames while keeping the tab underline', () => {
    expect(css).toMatch(/\[data-ykg-card\][^{]*\{[^}]*border:0/)
    expect(css).toMatch(/\[data-ykg-quiet="true"\][^{]*\{[^}]*border:0/)
    const resetAt = css.indexOf('[data-ykg-tab]{border:0')
    const underlineAt = css.indexOf('[data-ykg-tab]{border-bottom:2px')
    expect(resetAt).toBeGreaterThan(-1)
    expect(underlineAt).toBeGreaterThan(resetAt)
  })
  it('marks hand-written secondary controls as quiet', () => {
    expect(panel).toContain('data-ykg-quiet="true"')
    expect(panel).toContain('data-ykg-quiet={!obsFollowing}')
  })
})
