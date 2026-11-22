import { describe, it, expect } from 'vitest'
import { runEngine, type SpawnLike } from '../src/runner.ts'
import { DEFAULTS, resolveConfig } from '../src/config-core.ts'
import { resolvePaths } from '../src/paths.ts'

const settings = resolveConfig(DEFAULTS)
const paths = resolvePaths(settings)

/** Mock subprocess that captures the env and returns minimal JSON. */
function captureEnv(): { spawn: SpawnLike; envs: NodeJS.ProcessEnv[] } {
  const envs: NodeJS.ProcessEnv[] = []
  const spawn: SpawnLike = (opts) => {
    envs.push(opts.env)
    return {
      done: Promise.resolve({ exitCode: 0 }),
      collected: {
        stdout: { readFrom: () => ({ text: '{"ok":true}' }) },
        stderr: { readFrom: () => ({ text: '' }) },
      },
    }
  }
  return { spawn, envs }
}

const ctxBase = { python: 'python', paths, settings }

describe('runEngine 接线宿主输入框模型', () => {
  it('reads hostModel() live on every call and injects model + effort', async () => {
    const cap = captureEnv()
    let model = 'first-model'
    await runEngine(['doctor'], {
      ...ctxBase,
      subprocess: cap,
      hostModel: () => ({ provider: 'p', model, reasoningEffort: 'high' }),
    })
    expect(cap.envs[0].KAUTO_LLM_MODEL).toBe('first-model')
    expect(cap.envs[0].KAUTO_LLM_EFFORT).toBe('high')

    // Change the input-box model; the NEXT call must pick it up (live read).
    model = 'second-model'
    await runEngine(['doctor'], {
      ...ctxBase,
      subprocess: cap,
      hostModel: () => ({ provider: 'p', model, reasoningEffort: 'low' }),
    })
    expect(cap.envs[1].KAUTO_LLM_MODEL).toBe('second-model')
    expect(cap.envs[1].KAUTO_LLM_EFFORT).toBe('low')
  })

  it('works without a hostModel provider (no host service)', async () => {
    const cap = captureEnv()
    await runEngine(['doctor'], { ...ctxBase, subprocess: cap })
    expect(cap.envs[0].KAUTO_LLM_MODEL).toBeUndefined()
  })
})
