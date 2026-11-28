/**
 * tests/ui-opencode-layout.test.ts — the settings page follows the OpenCode Go
 * panel: flat sections split by hairlines, no card surfaces; each config field
 * is one row with the label left and the control right (user m02112).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))

describe('panel: OpenCode-style flat layout', () => {
  it('removes card surfaces from the root and every section', () => {
    const rootAt = panel.indexOf('data-ykg-root className=')
    const root = panel.slice(rootAt, rootAt + 120)
    expect(root).not.toMatch(/bg-layer|bg-page|bg-layer-2|rounded-lg|border-line/)
    const sections = [...panel.matchAll(/<section className="([^"]*)"/g)].map(m => m[1])
    expect(sections.length).toBeGreaterThanOrEqual(6)
    for (const cls of sections) {
      expect(cls, 'section still has a card surface: ' + cls).not.toMatch(/bg-layer|bg-page|rounded-lg|border-line/)
    }
  })
  it('renders every config field as one row, label left and control right', () => {
    expect(panel).toContain('data-ykg-field-main')
    expect(panel).toContain('data-ykg-field-control')
    expect(css).toMatch(/\[data-ykg-field\]\{[^}]*display:flex[^}]*justify-content:space-between/)
    expect(css).toMatch(/\[data-ykg-field-control\]\{[^}]*width:/)
  })
  it('stacks the field list vertically via injected CSS, not an uncompiled utility', () => {
    expect(panel).toContain('data-ykg-field-list')
    expect(css).toMatch(/\[data-ykg-field-list\]\{[^}]*flex-direction:column/)
  })
})
