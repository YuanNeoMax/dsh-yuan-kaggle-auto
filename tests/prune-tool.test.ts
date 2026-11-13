/**
 * tests/prune-tool.test.ts — kaggle_prune 两条出口必须是同一个形状。
 *
 * 这个工具有两个容易写错的地方，而且都不报错：
 *
 *   1. 没给 confirm 时把 --yes 悄悄去掉，引擎照样打印它会删的清单，
 *      调用方读到的是一份"删除报告" —— 一次删除都没发生。
 *   2. 两条出口返回不同的键（一条有 deleted:false，一条没有 deleted），
 *      调用方没法写一份判断。deleted 曾经等于 run.ok，而 ok 只说明退出码 0，
 *      "没有可删的" 也是 0。
 *
 * 所以这里跑的是真的工具定义：registerTools 注册出来的 execute 被调两次，
 * 一次不带 confirm、一次带，比较两次拿到的形状。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DEFAULTS, resolveConfig } from '../src/config.ts'
import { resolvePaths } from '../src/paths.ts'
import type { RunResult } from '../src/runner.ts'

const runs: string[][] = []
let nextResult: RunResult = {
  ok: true,
  value: { ok: true, removed: 0 },
  stdout: '{}',
  stderr: '',
  exitCode: 0,
}

vi.mock('../src/runner.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/runner.ts')>('../src/runner.ts')
  return {
    ...actual,
    runEngine: async (command: string[]) => {
      runs.push(command)
      return nextResult
    },
  }
})

const settings = resolveConfig(DEFAULTS)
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

const prune = (args: Record<string, unknown>) => tools.kaggle_prune!.execute(args)

describe('kaggle_prune', () => {
  beforeEach(() => {
    runs.length = 0
    nextResult = { ok: true, value: { ok: true, removed: 0 }, stdout: '{}', stderr: '', exitCode: 0 }
  })

  it('never passes --yes without confirm:true', async () => {
    for (const args of [{}, { dryRun: false }, { dryRun: false, confirm: false }]) {
      runs.length = 0
      await prune({ slug: 'titanic', ...args })
      const deleted = runs.filter((command) => command.includes('--yes'))
      expect(deleted, JSON.stringify(args)).toEqual([])
    }
  })

  it('lets the argument schema reject a truthy-string confirm before anything runs', async () => {
    // fork 出来的进程不会收到 "confirm": "true" 这种值：schema 在 execute
    // 之前就拒了。测试它是因为一旦这条边界被放宽，上面那条断言就失去意义 ——
    // 删除的确认门会和 submitGate 的严格布尔判断对不上。
    runs.length = 0
    await expect(prune({ slug: 'titanic', dryRun: false, confirm: 'true' })).rejects.toThrow(/confirm/)
    expect(runs).toEqual([])
  })

  it('previews even when it withheld the delete, so the reply says what would go', async () => {
    const withheld = await prune({ slug: 'titanic', dryRun: false })
    // Withholding --yes while printing the engine's list is how "listed" gets
    // read as "deleted"; the reply must carry the preview itself.
    expect(runs.length).toBe(1)
    expect(runs[0]).toContain('--dry-run')
    expect(withheld.dryRun).toBe(true)
    expect(withheld.preview).toBeTruthy()
    expect(withheld.reason).toBeTruthy()
    expect(withheld).not.toHaveProperty('deleted')
  })

  it('uses the same keys on the deleting path so one check covers both', async () => {
    nextResult = {
      ok: true,
      value: { ok: true, removed: 2, freed_bytes: 11 },
      stdout: '{}',
      stderr: '',
      exitCode: 0,
    }
    const done = await prune({ slug: 'titanic', dryRun: false, confirm: true })
    // Two runs: one preview, one real delete with --yes.
    expect(runs.length).toBe(2)
    expect(runs[1]).toContain('--yes')
    expect(done.dryRun).toBe(false)
    expect(done.preview).toBeTruthy()
    expect(done).not.toHaveProperty('deleted')
    // The honest record of "how many went" is the engine's own summary:
    // fromRun spreads the engine JSON onto the reply, so removed/freed_bytes
    // sit at the top level rather than under a value key.
    expect(done.removed).toBe(2)
    expect(done.freed_bytes).toBe(11)
  })

  it('still previews when dryRun is left at its default', async () => {
    const listed = await prune({ slug: 'titanic' })
    expect(runs.length).toBe(1)
    expect(runs[0]).toContain('--dry-run')
    expect(listed.dryRun).toBeUndefined()
  })
})
