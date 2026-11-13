/**
 * tests/submit-tool.test.ts — kaggle_submit 的两条路都必须是"先看后交"。
 *
 * 这个工具有一句承诺写在描述里：默认要 confirm: true 才真提交，否则只返回摘要。
 * 承诺容易在两层各丢一半：
 *
 *   - 门在宿主这边（submitGate）松了 → --yes 会直接到达引擎；
 *   - 门在，但预演不讲"文件到底合不合格" → 用户看到的是一个没有内容的 ok:true。
 *
 * 所以这里断言的是两件事：一次真提交最多花一次配额，预演必须先跑 validate。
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

const submit = (args: Record<string, unknown>) => tools.kaggle_submit!.execute(args)

describe('kaggle_submit', () => {
  beforeEach(() => {
    runs.length = 0
    reply = () => ({ ok: true, value: { ok: true }, stdout: '{}', stderr: '', exitCode: 0 })
  })

  it('validates before it reports what it would submit', async () => {
    const withheld = await submit({ slug: 'titanic' })
    expect(withheld.submitted).toBe(false)
    // 预演的唯一价值是"这个文件行不行"，所以它必须先跑 validate。
    expect(runs.length).toBe(1)
    expect(runs[0]).toEqual(['validate', 'titanic'])
    expect(runs.some((command) => command.includes('--yes'))).toBe(false)
  })

  it('spends exactly one quota when the gate opens', async () => {
    const done = await submit({ slug: 'titanic', confirm: true })
    const submits = runs.filter((command) => command[0] === 'submit')
    expect(submits.length).toBe(1)
    expect(submits[0]).toEqual(['submit', 'titanic', '--yes'])
    expect(done.ok).toBe(true)
  })

  it('reads "the competition is closed" out of exit 4 instead of a generic failure', async () => {
    // 退出码 4 是引擎的截止门。报成"文件有问题"会让人去重训一个已经没有意义的模型。
    reply = () => ({ ok: false, stdout: '', stderr: 'deadline passed', exitCode: 4, error: '比赛已截止' })
    const closed = await submit({ slug: 'titanic', confirm: true })
    expect(closed.ok).toBe(false)
    expect(closed.reason).toBe('competition_closed')
    expect(String(closed.advice)).toMatch(/不要再|不会改变/)
  })

  it('forwards message and expect only when they are actually given', async () => {
    await submit({ slug: 'titanic', confirm: true })
    const without = runs.find((command) => command[0] === 'submit')!
    expect(without).not.toContain('--message')
    expect(without).not.toContain('--expect')

    runs.length = 0
    await submit({ slug: 'titanic', confirm: true, message: '  lgbm 5f  ', expect: 0.77 })
    const with_ = runs.find((command) => command[0] === 'submit')!
    expect(with_).toContain('--message')
    expect(with_[with_.indexOf('--message') + 1]).toBe('lgbm 5f')
    expect(with_[with_.indexOf('--expect') + 1]).toBe('0.77')
  })
})
