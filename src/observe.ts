import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

/** 引擎侧旁路写出的会话原文文件名（与 engine/kauto/observe.py 共享契约）。 */
export const SESSION_FILE = 'llm_session.jsonl'

const ARTIFACTS = ['journal.json', 'iterate.json', 'baseline.json', 'run_manifest.json', SESSION_FILE]

export interface ObsNode {
  id: string
  stage?: string
  score?: number | null
  plan?: string
  parent?: string | null
  error?: string
  analysis?: string
  round_no?: number
  seconds?: number
  accepted?: boolean
  leak?: unknown
  codeInArchive: boolean
  [key: string]: unknown
}

export interface ObsTrial {
  round?: number
  stage?: string
  ok?: boolean
  node?: string
  parent?: string
  score?: number | null
  improved?: boolean
  family?: string
  error?: string
  [key: string]: unknown
}

export interface ObsEvent {
  line: number
  ts: number
  slug: string
  stage?: string
  model?: string
  effort?: string
  prompt?: string
  response?: string
  seconds?: number
  ok?: boolean
  node?: string
  [key: string]: unknown
}

export interface Observation {
  slug: string
  nodes: ObsNode[]
  trials: ObsTrial[]
  events: ObsEvent[]
  errors: string[]
  baseline?: Record<string, unknown>
  manifest?: Record<string, unknown>
  summary?: Record<string, unknown>
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    if (!existsSync(path)) return undefined
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>
    }
    return undefined
  } catch {
    return undefined
  }
}

function safeDir(root: string, slug: string): string | undefined {
  if (!slug || slug === '.' || slug === '..') return undefined
  if (slug.includes('/') || slug.includes('\\') || slug.includes('\0')) return undefined
  const base = resolve(root)
  const dir = resolve(base, slug)
  if (dir === base || !dir.startsWith(base + sep)) return undefined
  return dir
}

/** 只列出真正含引擎产物的竞赛目录，排除空目录与散落文件。 */
export function listSlugs(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ARTIFACTS.some((a) => existsSync(join(root, entry.name, a))))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** 读一次观测快照；坏行跳过，sinceLine 之后的行才返回。 */
export function readObservation(root: string, slug: string, sinceLine = 0): Observation {
  const out: Observation = { slug, nodes: [], trials: [], events: [], errors: [] }
  const dir = safeDir(root, slug)
  if (!dir) {
    out.errors.push('invalid slug')
    return out
  }

  const journal = readJson(join(dir, 'journal.json'))
  if (journal && Array.isArray(journal.nodes)) {
    out.nodes = (journal.nodes as Record<string, unknown>[]).map((n) => {
      const id = String(n.id ?? '')
      const codeInArchive = n.code_in_archive === true
        || existsSync(join(dir, 'archive', id, 'candidate.py'))
      const node: ObsNode = { ...(n as Omit<ObsNode, 'id' | 'codeInArchive'>), id, codeInArchive }
      return node
    })
  }

  const iterate = readJson(join(dir, 'iterate.json'))
  if (iterate && Array.isArray(iterate.trials)) {
    out.trials = iterate.trials as ObsTrial[]
    out.summary = iterate as Record<string, unknown>
  }

  const baseline = readJson(join(dir, 'baseline.json'))
  if (baseline) out.baseline = baseline
  const manifest = readJson(join(dir, 'run_manifest.json'))
  if (manifest) out.manifest = manifest

  const sessionPath = join(dir, SESSION_FILE)
  if (existsSync(sessionPath)) {
    try {
      const lines = readFileSync(sessionPath, 'utf8').split(/\r?\n/)
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const value: unknown = JSON.parse(line.replace(/^\uFEFF/, ''))
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue
          const row = value as Record<string, unknown>
          const no = Number(row.line)
          if (!Number.isFinite(no) || no <= sinceLine) continue
          out.events.push({ ...row, line: no } as ObsEvent)
        } catch {
          // 坏行跳过：引擎可能在写入中途被杀，尾部半行不算数据。
        }
      }
    } catch {
      out.errors.push('session read failed')
    }
  }
  return out
}
