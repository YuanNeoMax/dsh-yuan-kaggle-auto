/**
 * tests/ui-tabs.test.ts — the panel reads as tabbed pages, with no card frames
 * or surface fills; each section shows only on its own tab (user m02204).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))

describe('panel: tabbed pages without card frames', () => {
  it('tracks the active tab and renders accessible tab buttons', () => {
    expect(panel).toMatch(/useState<TabKey>\('start'\)/)
    expect(panel).toContain('role="tab"')
    expect(panel).toContain('aria-selected=')
    expect(panel).toContain('data-ykg-tabs')
  })
  it('gates every section behind its own tab', () => {
    for (const key of ['start','status','board','observe','config','log']) {
      expect(panel, 'missing tab gate: ' + key).toContain("activeTab === '" + key + "'")
    }
  })
  it('pins the tab strip layout in injected CSS', () => {
    expect(css).toMatch(/\[data-ykg-tabs\]\s*\{[^}]*display:flex/)
    expect(css).toMatch(/\[data-ykg-tab\]\s*\{[^}]*border-bottom/)
  })
  it('removes card frames and fills from actions, empty states and the log', () => {
    const card = panel.slice(panel.indexOf('function ActionCard'), panel.indexOf('function EmptyState'))
    expect(card).not.toMatch(/bg-page|bg-layer|rounded-md|border-line/)
    const empty = panel.slice(panel.indexOf('function EmptyState'), panel.indexOf('function StatusRow'))
    expect(empty).not.toMatch(/bg-page|bg-layer|border-line|rounded-md/)
    const logAt = panel.indexOf('data-ykg-log')
    expect(panel.slice(logAt, logAt + 350)).not.toMatch(/bg-page|rounded-md/)
  })
})
