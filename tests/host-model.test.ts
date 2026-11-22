import { describe, it, expect } from 'vitest'
import { readHostModelSelection, hostModelEnv, type HostModelSelection } from '../src/host-model.ts'
import { DEFAULTS, resolveConfig, type Settings } from '../src/config-core.ts'

function ctxWith(sel: unknown): any {
  return { get: (name: string) => name === 'agentDefaultModel'
    ? { currentSelection: () => sel } : undefined }
}

describe('readHostModelSelection: 读输入框当前模型', () => {
  it('returns the live selection from agentDefaultModel', () => {
    const sel = { provider: 'dsh-opencode-go', model: 'hy4-flash-free', reasoningEffort: 'high' }
    expect(readHostModelSelection(ctxWith(sel))).toEqual(sel)
  })
  it('returns undefined when the service is absent', () => {
    expect(readHostModelSelection({ get: () => undefined })).toBeUndefined()
  })
  it('returns undefined when currentSelection throws', () => {
    const ctx = { get: () => ({ currentSelection: () => { throw new Error('boom') } }) }
    expect(readHostModelSelection(ctx)).toBeUndefined()
  })
  it('rejects empty or malformed selections', () => {
    expect(readHostModelSelection(ctxWith({ provider: '', model: 'x' }))).toBeUndefined()
    expect(readHostModelSelection(ctxWith({ provider: 'p', model: '' }))).toBeUndefined()
    expect(readHostModelSelection(ctxWith({ model: 'x' }))).toBeUndefined()
    expect(readHostModelSelection(ctxWith(null))).toBeUndefined()
  })
})

describe('hostModelEnv: 把输入框模型转成引擎环境变量', () => {
  const base = resolveConfig(DEFAULTS)
  const sel: HostModelSelection = { provider: 'dsh-opencode-go', model: 'hy4-flash-free', reasoningEffort: 'high' }

  it('injects model + effort when no manual override', () => {
    const env = hostModelEnv(base, sel)
    expect(env.KAUTO_LLM_MODEL).toBe('hy4-flash-free')
    expect(env.KAUTO_LLM_EFFORT).toBe('high')
    // provider is a DSH-internal id, not an engine channel; never inject it.
    expect(env.KAUTO_LLM_PROVIDER).toBeUndefined()
  })
  it('omits effort for off/none/empty', () => {
    for (const e of ['off', 'none', '', undefined]) {
      const env = hostModelEnv(base, { ...sel, reasoningEffort: e })
      expect(env.KAUTO_LLM_EFFORT).toBeUndefined()
    }
  })
  it('manual llmModel wins over the host selection', () => {
    const manual = resolveConfig({ ...DEFAULTS, llmModel: 'my-custom-model' })
    const env = hostModelEnv(manual, sel)
    expect(env.KAUTO_LLM_MODEL).toBeUndefined()
    expect(env.KAUTO_LLM_EFFORT).toBe('high')
  })
  it('a custom endpoint disables host-model injection entirely', () => {
    const custom = resolveConfig({ ...DEFAULTS, llmBaseUrl: 'http://localhost:1234/v1', llmApiKey: 'k' })
    const env = hostModelEnv(custom, sel)
    expect(env.KAUTO_LLM_MODEL).toBeUndefined()
    expect(env.KAUTO_LLM_EFFORT).toBeUndefined()
  })
  it('returns empty when there is no host selection', () => {
    expect(hostModelEnv(base, undefined)).toEqual({})
  })
})
