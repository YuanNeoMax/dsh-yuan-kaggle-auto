/**
 * tests/ui-card-alignment.test.ts — the host utility engine compiles flex
 * but not flex-1/gap in this panel. The action card content then centers and
 * the section title sticks to its note (user m02081). Force both in panelCss.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))

describe('panel: card content aligns left and section title has a gap', () => {
  it('forces card content to the left with a filled text column', () => {
    expect(css).toMatch(/\[data-ykg-card\][^{]*\{[^}]*justify-content:flex-start/)
    expect(css).toMatch(/\[data-ykg-card\][^{]*\{[^}]*text-align:left/)
    expect(css).toMatch(/\[data-ykg-card\][^{]*>[^{]*span[^{]*\{[^}]*flex:1/)
  })
  it('gives the section title row a real gap', () => {
    expect(panel).toContain('data-ykg-section-title')
    expect(css).toMatch(/\[data-ykg-section-title\][^{]*\{[^}]*gap:/)
  })
})
