/**
 * tests/ui-layout-css.test.ts — utility classes are compiled by the host at
 * runtime; if flex-col is not in its engine the sections stack sideways
 * (user m02006). The injected style must force column direction itself.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))

describe('panel: injected CSS forces vertical stacking', () => {
  it('pins sections, actions and optional cards to a column', () => {
    expect(css).toMatch(/\[data-ykg-sections\][^{]*\{[^}]*flex-direction:column/)
    expect(css).toMatch(/\[data-ykg-actions\][^{]*\{[^}]*flex-direction:column/)
    expect(css).toMatch(/\[data-ykg-optional\][^{]*\{[^}]*flex-direction:column/)
  })
})
