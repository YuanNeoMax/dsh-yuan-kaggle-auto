/**
 * tests/ui-card-layout.test.ts — the settings page reads as separate cards,
 * like the OpenCode Go / computer-control pages, not one long ruled sheet.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')

describe('panel: card layout', () => {
  it('separates sections with gaps, not one divided sheet', () => {
    expect(panel).toContain('flex flex-col gap-3')
    expect(panel).not.toContain('<div className="divide-y divide-line border-t border-line">')
  })
  it('uses flat hairline-separated sections, no rounded card surfaces', () => {
    const sections = [...panel.matchAll(/<section className="([^"]*)"/g)].map(m => m[1])
    expect(sections.length).toBeGreaterThanOrEqual(6)
    for (const cls of sections) {
      expect(cls, 'section still has a card surface: ' + cls).not.toMatch(/bg-layer|bg-page|rounded-lg/)
    }
  })
})
