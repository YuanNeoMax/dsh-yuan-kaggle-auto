import { describe, it, expect } from 'vitest'
import { summarizeObservation } from '../src/observe-view.ts'
import type { Observation } from '../src/observe.ts'

const state = (over: Partial<Observation> = {}): Observation => ({
  slug: 'titanic', nodes: [], trials: [], events: [], errors: [], ...over,
})

describe('summarizeObservation', () => {
  it('produces empty rows for no data', () => {
    const s = summarizeObservation(state())
    expect(s.nodeRows).toEqual([])
    expect(s.eventRows).toEqual([])
  })

  it('formats node rows with stage/score/id', () => {
    const s = summarizeObservation(state({ nodes: [
      { id: 'abcd1234ef', stage: 'draft', score: 0.61234 },
      { id: 'zz', stage: 'improve', score: null, codeInArchive: true },
    ] }))
    expect(s.nodeRows.length).toBe(2)
    expect(s.nodeRows[0].label).toContain('draft')
    expect(s.nodeRows[0].value).toContain('0.612')
    expect(s.nodeRows[1].value).toBe('—')
  })

  it('formats llm events with model/effort/duration and marks failures', () => {
    const s = summarizeObservation(state({ events: [
      { line: 1, ts: 1000, slug: 'titanic', stage: 'draft', model: 'm1', effort: 'high', prompt: 'p', response: 'r', seconds: 12.345, ok: true },
      { line: 2, ts: 2000, slug: 'titanic', stage: 'improve', model: 'm2', prompt: 'p2', response: '', seconds: 3, ok: false },
    ] }))
    expect(s.eventRows.length).toBe(2)
    expect(s.eventRows[0].title).toContain('m1')
    expect(s.eventRows[0].title).toContain('high')
    expect(s.eventRows[0].meta).toContain('12.3')
    expect(s.eventRows[1].failed).toBe(true)
  })

  it('exposes errors and a headline', () => {
    const s = summarizeObservation(state({
      errors: ['invalid slug'],
      summary: { final_cv: 0.72, nodes_total: 9 },
    }))
    expect(s.headline).toContain('titanic')
    expect(s.errors).toEqual(['invalid slug'])
  })
})
