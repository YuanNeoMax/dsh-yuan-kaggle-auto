import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dsh?: { engines?: { dsh?: string } }
  devDependencies?: Record<string, string>
}

describe('host compatibility declaration', () => {
  it('targets the installed host baseline (DSH >= 0.2.2-rc.5)', () => {
    expect(pkg.dsh?.engines?.dsh).toBe('>=0.2.2-rc.5')
  })

  it('pins the dsh devDependencies to the same rc.5 baseline', () => {
    for (const p of ['session', 'settings', 'tools']) {
      expect(pkg.devDependencies?.[`@deepseek-ai/dsh-${p}`]).toBe('0.2.2-rc.5')
    }
  })
})
