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
})
