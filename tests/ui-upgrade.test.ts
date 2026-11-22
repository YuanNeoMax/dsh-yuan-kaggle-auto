import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')

describe('ui upgrade: settings fields explain their own errors', () => {
  it('links the error text to the input it belongs to', () => {
    expect(panel).toContain('aria-invalid=')
    expect(panel).toContain('aria-describedby=')
    expect(panel).toContain('data-ykg-field-error')
  })
  it('validates on blur instead of only at save time', () => {
    expect(panel).toContain('onBlur=')
    expect(panel).toContain('validateFieldValue')
  })
  it('reserves the error line so fixing a field never jumps the layout', () => {
    expect(panel).toMatch(/data-ykg-field-error[^>]*min-h-/)
  })
})

describe('ui upgrade: submit feedback is visible and announced', () => {
  it('shows a saving state on the button while mutate is in flight', () => {
    expect(panel).toContain('saving')
    expect(panel).toMatch(/disabled={!writable \|\| saving \|\| pending\.length === 0\}/)
  })
  it('announces the save result politely', () => {
    expect(panel).toContain('role="status"')
  })
})

describe('ui upgrade: groups and events carry a semantic glyph', () => {
  it('gives every settings group its own icon', () => {
    for (const g of ['gear', 'bolt', 'box']) expect(panel).toContain("glyph: '" + g + "'")
  })
  it('marks observation events by outcome, not colour alone', () => {
    expect(panel).toContain("row.failed ? 'warn' : 'ok'")
  })
})