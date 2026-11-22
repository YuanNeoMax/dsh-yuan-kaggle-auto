import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { listSlugs, readObservation, SESSION_FILE } from '../src/observe.ts'

function sandbox(): string {
  return mkdtempSync(join(tmpdir(), 'kauto-observe-'))
}

function seed(root: string, slug = 'demo'): string {
  const dir = join(root, slug)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'journal.json'), JSON.stringify({
    slug,
    metric_maximize: false,
    nodes: [
      { id: 'baseline', stage: 'draft', score: 0.65, plan: 'LightGBM 基线', error: '', analysis: '', round_no: 0, accepted: false },
      { id: 'abc', stage: 'improve', score: 0.71, plan: '加交叉特征', error: '', analysis: '有效', round_no: 1, accepted: true, code_in_archive: true },
    ],
    children: { baseline: ['abc'] },
  }))
  writeFileSync(join(dir, 'iterate.json'), JSON.stringify({
    slug, final_cv: 0.71, baseline_cv: 0.65, trials: [
      { round: 1, stage: 'improve', ok: true, node: 'abc', score: 0.71, improved: true },
    ],
  }))
  writeFileSync(join(dir, SESSION_FILE),
    JSON.stringify({ line: 1, ts: 1000, slug, stage: 'draft', model: 'm1', prompt: 'p1', response: 'r1', seconds: 1, ok: true }) + '\n' +
    '{broken\n' +
    JSON.stringify({ line: 3, ts: 1002, slug, stage: 'improve', model: 'm2', prompt: 'p2', response: 'r2', seconds: 2, ok: true }) + '\n')
  return dir
}

describe('kauto observation reader', () => {
  it('returns empty state for a missing work root', () => {
    const root = sandbox()
    try {
      expect(listSlugs(root)).toEqual([])
      const state = readObservation(root, 'demo')
      expect(state.slug).toBe('demo')
      expect(state.nodes).toEqual([])
      expect(state.events).toEqual([])
      expect(state.errors).toEqual([])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('lists only competition dirs that carry engine artifacts', () => {
    const root = sandbox()
    try {
      seed(root, 'titanic')
      mkdirSync(join(root, 'empty-dir'))
      writeFileSync(join(root, 'loose.txt'), 'x')
      expect(listSlugs(root)).toEqual(['titanic'])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('reads journal + trials + incremental llm events', () => {
    const root = sandbox()
    try {
      seed(root)
      const all = readObservation(root, 'demo')
      expect(all.nodes.map(n => n.id)).toEqual(['baseline', 'abc'])
      expect(all.nodes[1].codeInArchive).toBe(true)
      expect(all.trials[0].improved).toBe(true)
      expect(all.events.map(e => e.line)).toEqual([1, 3])
      expect(all.events[1].model).toBe('m2')
      const tail = readObservation(root, 'demo', 1)
      expect(tail.events.map(e => e.line)).toEqual([3])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects a slug that escapes the work root', () => {
    const root = sandbox()
    try {
      const state = readObservation(root, '../secret')
      expect(state.nodes).toEqual([])
      expect(state.errors.length).toBeGreaterThan(0)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('reads baseline and run manifest when present', () => {
    const root = sandbox()
    try {
      const dir = seed(root)
      writeFileSync(join(dir, 'baseline.json'), JSON.stringify({ metric: 'logloss', valid_score: 0.65 }))
      writeFileSync(join(dir, 'run_manifest.json'), JSON.stringify({ stage: 'iterate', code_fingerprint: 'abc' }))
      const state = readObservation(root, 'demo')
      expect(state.baseline?.metric).toBe('logloss')
      expect(state.manifest?.stage).toBe('iterate')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
