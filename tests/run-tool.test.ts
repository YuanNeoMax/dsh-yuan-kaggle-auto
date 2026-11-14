/**
 * tests/run-tool.test.ts — kaggle_run 的提交结果也必须读得懂退出码 4。
 *
 * kaggle_submit 已经把引擎的截止门（exit 4）翻译成 competition_closed，
 * 但 kaggle_run 走的是 invoke() 的通用结果：模型看到的是泛化错误，
 * 会以为 submission 文件坏了而重训。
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

const run = (args: Record<string, unknown>) => tools.kaggle_run!.execute(args)

describe('kaggle_run', () => {
  beforeEach(() => {
    runs.length = 0
    reply = () => ({ ok: true, value: { ok: true }, stdout: '{}', stderr: '', exitCode: 0 })
  })

  it('reads "the competition is closed" out of exit 4 instead of a generic failure', async () => {
    reply = () => ({ ok: false, stdout: '', stderr: 'deadline passed', exitCode: 4, error: '比赛已截止' })
    const closed = await run({ slug: 'titanic', submit: true, confirm: true })
    expect(closed.ok).toBe(false)
    expect(closed.reason).toBe('competition_closed')
    expect(String(closed.advice)).toMatch(/不要再|不会改变/)
  })
})
