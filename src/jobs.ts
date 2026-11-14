/**
 * src/jobs.ts — bounded, cancellable job logs behind one-click actions.
 *
 * A panel click starts a multi-minute operation (venv creation, pip, a full
 * `kaggle_run`). The HTTP request that triggered it must return immediately,
 * and the panel then polls a job id. This is the smallest structure that makes
 * that true: a ring buffer of lines plus a done flag, with an auto-expiry so a
 * forgotten job does not pin memory for the life of the process.
 */
import { randomBytes } from 'node:crypto'

export interface Job {
  id: string
  kind: string
  lines: string[]
  done: boolean
  ok: boolean
  /** Total accepted pushes. This is the polling cursor's coordinate space. */
  totalPushed: number
  startedAt: number
  finishedAt?: number
  /** Called when a job is cancelled; implementations kill their child. */
  cancel?: () => void
}

const MAX_LINES = 2000
const MAX_LINE = 4_000
/** Finished jobs stay readable for this long, then are reaped. */
const LINGER_MS = 15 * 60 * 1000

export interface JobBoard {
  start(kind: string, cancel?: () => void): JobWithSink
  get(id: string): Job | undefined
  list(): Job[]
  cancel(id: string): boolean
  /** Kill every running job; called from host teardown. */
  cancelAll(): void
}

export interface JobWithSink extends Job {
  push(line: string): void
  finish(ok: boolean): void
}

let counter = 0

/**
 * Job ids carry a random suffix on top of the counter.
 *
 * A bare `job-<n>` is guessable, and the polling route is the only thing
 * between one logged-in tab and another tab's engine log. The counter stays
 * so an id still sorts and reads well in a UI; the suffix is what makes
 * enumeration useless.
 */
function jobId(next: number): string {
  return 'job-' + String(next) + '-' + randomBytes(4).toString('hex')
}

export function createJobBoard(now: () => number = Date.now): JobBoard {
  const jobs = new Map<string, JobWithSink>()

  const reap = (): void => {
    const at = now()
    for (const [id, job] of jobs) {
      if (job.done && job.finishedAt !== undefined && at - job.finishedAt > LINGER_MS) jobs.delete(id)
    }
  }

  const board: JobBoard = {
    start(kind, cancel) {
      counter += 1
      const job: JobWithSink = {
        id: jobId(counter),
        kind,
        lines: [],
        done: false,
        ok: false,
        totalPushed: 0,
        startedAt: now(),
        cancel,
        push(line: string) {
          if (job.done) return
          const text = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line
          job.lines.push(text)
          // Ring buffer: drop from the head so the newest lines always survive.
          // Count accepted pushes in an absolute sequence, never as an array
          // index: after a drop every index shifts left by one.
          job.totalPushed += 1
          if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES)
        },
        finish(ok: boolean) {
          if (job.done) return
          job.done = true
          job.ok = ok
          job.finishedAt = now()
        },
      }
      jobs.set(job.id, job)
      reap()
      return job
    },
    get(id) {
      // /job is the only route the panel polls; running jobs are never reaped,
      // but a finished one whose linger window has passed must not stay in the
      // Map (nor keep answering 200) just because nobody opened /jobs.
      reap()
      return jobs.get(id)
    },
    list() {
      reap()
      return [...jobs.values()]
    },
    cancel(id) {
      const job = jobs.get(id)
      if (!job || job.done) return false
      try {
        job.cancel?.()
      } catch {
        // A cancel hook that throws must not leave the job marked running.
      }
      job.push('[kauto] 已请求取消')
      job.finish(false)
      return true
    },
    cancelAll() {
      for (const job of jobs.values()) {
        if (job.done) continue
        try {
          job.cancel?.()
        } catch {
          // ignore
        }
        job.finish(false)
      }
    },
  }
  return board
}

/**
 * Incremental read: only hand back lines the caller has not seen.
 *
 * `offset` / `nextOffset` are absolute push sequence numbers, NOT indices into
 * the retained array. The ring drops from the head once it holds MAX_LINES, so
 * an array index stops advancing exactly when a long job gets interesting:
 * every later poll would ask for index 2000 of a 2000-line array and receive
 * nothing while the engine kept writing. `firstSeq` is the sequence number of
 * job.lines[0]; a client that never polled is clamped to the retained window
 * instead of being handed an empty tail or a duplicate prefix.
 *
 * The completion flag is `succeeded`, not `ok` — the HTTP envelope already uses
 * `ok` for "the request was served", and collapsing the two makes a job that
 * ran and failed indistinguishable from a route that errored.
 */
export function readJobSlice(job: Job, offset: number): { lines: string[]; nextOffset: number; done: boolean; succeeded: boolean } {
  const total = job.totalPushed
  const firstSeq = Math.max(0, total - job.lines.length)
  const requested = Math.floor(offset) || 0
  const start = Math.max(firstSeq, Math.min(total, requested))
  return {
    lines: job.lines.slice(start - firstSeq),
    nextOffset: total,
    done: job.done,
    succeeded: job.ok,
  }
}