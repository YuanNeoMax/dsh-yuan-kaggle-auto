import { describe, it, expect } from 'vitest'
import * as indexMod from '../src/index.ts'

// Imported as a namespace so a missing export fails at call time, not at link
// time: we want the whole file to run and report the real缺口.
const registerPromptSection = (indexMod as unknown as {
  registerPromptSection?: (ctx: unknown, settings: () => unknown) => (() => void) | undefined
}).registerPromptSection

function ctxWith(systemPrompt: unknown): unknown {
  return { reflect: { get: (n: string) => (n === 'systemPrompt' ? systemPrompt : undefined) } }
}

describe('system prompt contribution', () => {
  it('registers through section() with a LIVE text provider (not the ghost addSection)', () => {
    let captured: { name: string; order: number; text: (ctx?: unknown) => string } | undefined
    let disposed = false
    const sp = {
      addSection: () => () => {},
      section: (s: { name: string; order: number; text: (ctx?: unknown) => string }) => {
        captured = s
        return () => { disposed = true }
      },
    }
    let cfg = { requireConfirm: true, autoSubmit: false }
    const off = registerPromptSection?.(ctxWith(sp), () => cfg)
    expect(captured, 'must call systemPrompt.section(...)').toBeDefined()
    expect(typeof captured!.text).toBe('function')
    expect(captured!.name).toBeTruthy()

    const before = captured!.text()
    cfg = { requireConfirm: false, autoSubmit: true }
    const after = captured!.text()
    expect(before).toContain('必须带 confirm: true')
    expect(after).toContain('已关闭确认门')
    expect(after).toContain('允许你自己判断提交时机')
    off?.()
    expect(disposed).toBe(true)
  })

  it('degrades quietly when the host has no section()', () => {
    const sp = { addSection: () => () => {} }
    expect(() => registerPromptSection?.(ctxWith(sp), () => ({}))).not.toThrow()
    expect(registerPromptSection?.(ctxWith(sp), () => ({}))).toBeUndefined()
  })
})
