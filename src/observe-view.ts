import type { Observation } from './observe.ts'

export interface ViewRow {
  key: string
  label: string
  value: string
  [extra: string]: unknown
}

export interface EventRow {
  key: string
  title: string
  meta: string
  prompt: string
  response: string
  failed: boolean
}

export interface ObservationView {
  headline: string
  nodeRows: ViewRow[]
  eventRows: EventRow[]
  errors: string[]
}

const score = (v: unknown): string => {
  if (typeof v === 'number' && Number.isFinite(v)) return v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return '—'
}

/** Pure view model: the client renders these rows, so they are testable without React. */
export function summarizeObservation(state: Observation): ObservationView {
  const finalCv = (state.summary as Record<string, unknown> | undefined)?.final_cv
  const headline = finalCv !== undefined
    ? state.slug + ' · 最终 CV ' + score(finalCv)
    : state.slug

  const nodeRows: ViewRow[] = state.nodes.map((node) => ({
    key: String(node.id),
    label: String(node.stage ?? '节点') + ' · ' + String(node.id).slice(0, 10),
    value: score(node.score),
    detail: typeof node.error === 'string' ? node.error : '',
  }))

  const eventRows: EventRow[] = state.events.map((event) => {
    const title = [event.model || '模型', event.effort].filter(Boolean).join(' · ') + ' · ' + String(event.stage ?? '')
    const meta = '第 ' + String(event.line) + ' 条 · ' + score(event.seconds) + 's'
    return {
      key: String(event.line),
      title,
      meta,
      prompt: String(event.prompt ?? ''),
      response: String(event.response ?? ''),
      failed: event.ok === false,
    }
  })

  return { headline, nodeRows, eventRows, errors: [...state.errors] }
}
