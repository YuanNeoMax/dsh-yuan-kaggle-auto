/**
 * tests/insights-tool.test.ts — kaggle_insights 是薄封装，不是又一套判据。
 *
 * 真调 execute，钉住三件事：argv 恰为 [insights, slug]、引擎结果透传、
 * 非法 slug 在 spawn 之前被 make() 的守卫拦下。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DEFAULTS, resolveConfig } from '../src/config.ts'
import { resolvePaths } from '../src/paths.ts'
import type { RunResult } from '../src/runner.ts'

const runs: string[][] = []
let reply: (command: string[]) => RunResult = () => ({
  ok: true,
  value: { ok: true },
  stdout: '{}',
  stderr: '',
  exitCode: 0,
})

vi.mock('../src/runner.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/runner.ts')>('../src/runner.ts')
  return {
    ...actual,
    runEngine: async (command: string[]) => {
      runs.push(command)
      return reply(command)
    },
  }
})

const settings = resolveConfig({ ...DEFAULTS, requireConfirm: true })
const { registerTools } = await import('../src/tools.ts')

type Tool = { execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>> }
const tools: Record<string, Tool> = {}
registerTools((tool) => {
  const definition = tool as Tool & { name: string }
  tools[definition.name] = definition
}, {
  settings: () => settings,
  paths: () => resolvePaths(settings),
  python: async () => ({ ok: true as const, python: '/fake/python' }),
  egoAvailable: () => false,
  acquire: async () => () => undefined,
})

const insight = (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const tool = tools.kaggle_insights
  // RED: the tool is not registered yet. Return a sentinel so the tests
  // fail on assertions (not on a TypeError that would abort the whole file).
  if (!tool) return Promise.resolve({ ok: false, error: 'kaggle_insights 未注册' })
  return tool.execute(args)
}

describe('kaggle_insights', () => {
  beforeEach(() => {
    runs.length = 0
    reply = () => ({ ok: true, value: { ok: true }, stdout: '{}', stderr: '', exitCode: 0 })
  })

  it('runs only the offline insights command with the slug', async () => {
    reply = () => ({
      ok: true,
      value: { ok: true, offline: true, stage: 'ready_to_submit', blockers: [] },
      stdout: '{}',
      stderr: '',
      exitCode: 0,
    })
    const out = await insight({ slug: 'titanic' })
    expect(runs).toEqual([['insights', 'titanic']])
    expect(out.ok).toBe(true)
    expect(out.offline).toBe(true)
    expect(out.stage).toBe('ready_to_submit')
  })

  it('passes no option the engine does not know', async () => {
    await insight({ slug: 'titanic', refresh: true, limit: 9 })
    expect(runs[0]).toEqual(['insights', 'titanic'])
  })

  it('rejects a malformed slug before spawning the engine', async () => {
    const bad = await insight({ slug: '--help' })
    expect(bad.ok).toBe(false)
    expect(String(bad.error)).toMatch(/slug/)
    expect(runs.length).toBe(0)
  })
})
