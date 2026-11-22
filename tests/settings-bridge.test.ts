/**
 * tests/settings-bridge.test.ts — reading/writing config must not trip the
 * Cordis strict inject trap (screenshot: cannot get property "remote.settings"
 * without inject). The dotted service is fetched with the non-strict get().
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')

describe('panel: settings bridge', () => {
  it('uses the non-strict get() for the dotted remote.settings service', () => {
    expect(panel).toContain('ctx.get?.(\'remote.settings\')')
    expect(panel).not.toContain('ctx.remote?.settings.describe()')
    expect(panel).not.toContain('ctx.remote?.settings.mutate(')
  })
})
