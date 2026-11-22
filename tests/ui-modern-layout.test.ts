/**
 * tests/ui-modern-layout.test.ts — the panel reads as modern full-width cards,
 * not a grid of little squares or a two-column form (user m01822).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')

describe('panel: modern card layout', () => {
  it('renders action cards as one full-width column, not a square grid', () => {
    const at = panel.indexOf('data-ykg-actions className=')
    expect(at).toBeGreaterThan(0)
    const block = panel.slice(at, at + 200)
    expect(block).toContain('flex flex-col')
    expect(block).not.toMatch(/grid-cols-\d|@\[\d+rem\]:grid-cols/)
  })
  it('renders optional cards as one full-width column, not a two-column grid', () => {
    const at = panel.indexOf('data-ykg-optional className=')
    expect(at).toBeGreaterThan(0)
    const block = panel.slice(at, at + 200)
    expect(block).toContain('flex flex-col')
    expect(block).not.toMatch(/grid-cols-\d|@\[\d+rem\]:grid-cols/)
  })
  it('renders settings fields as full-width rows, not a two-column form grid', () => {
    const at = panel.indexOf('data-ykg-group-body')
    expect(at).toBeGreaterThan(0)
    const block = panel.slice(at, at + 600)
    expect(block).not.toMatch(/@\[34rem\]:grid-cols-2/)
  })
})
