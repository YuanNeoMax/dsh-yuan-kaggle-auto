import { describe, it, expect } from 'vitest'
import { createJobBoard, readJobSlice } from '../src/jobs.ts'

describe('job board', () => {
  it('accumulates lines and reports completion', () => {
    const board = createJobBoard()
    const job = board.start('setup')
    job.push('one')
    job.push('two')
    expect(job.lines).toEqual(['one', 'two'])
    expect(job.done).toBe(false)
    job.finish(true)
    expect(job.done).toBe(true)
    expect(job.ok).toBe(true)
  })

  it('ignores pushes after completion', () => {
    const board = createJobBoard()
    const job = board.start('x')
    job.finish(true)
    job.push('late')
    expect(job.lines).toEqual([])
  })

  it('is idempotent on finish', () => {
    const board = createJobBoard()
    const job = board.start('x')
    job.finish(true)
    job.finish(false)
    expect(job.ok).toBe(true)
  })

  it('keeps the newest lines in a ring buffer', () => {
    const board = createJobBoard()
    const job = board.start('noisy')
    for (let i = 0; i < 2_500; i += 1) job.push(`line-${i}`)
    // The head is dropped, so the tail (which names the failure) always survives.
    expect(job.lines.length).toBe(2_000)
    expect(job.lines.at(-1)).toBe('line-2499')
    expect(job.lines[0]).toBe('line-500')
  })

  it('hands back only unseen lines', () => {
    const board = createJobBoard()
    const job = board.start('x')
    job.push('a')
    job.push('b')
    const first = readJobSlice(job, 0)
    expect(first.lines).toEqual(['a', 'b'])
    expect(first.nextOffset).toBe(2)
    job.push('c')
    const second = readJobSlice(job, first.nextOffset)
    expect(second.lines).toEqual(['c'])
  })

  it('reports success separately from request success', () => {
    const board = createJobBoard()
    const job = board.start('x')
    job.finish(false)
    const slice = readJobSlice(job, 0)
    // `succeeded` is the job's outcome; the HTTP envelope owns `ok`.
    expect(slice.succeeded).toBe(false)
    expect(slice.done).toBe(true)
  })

  it('cancels a running job through its hook', () => {
    let cancelled = false
    const board = createJobBoard()
    const job = board.start('long', () => { cancelled = true })
    expect(board.cancel(job.id)).toBe(true)
    expect(cancelled).toBe(true)
    expect(job.done).toBe(true)
    // Cancelling twice is not an error, just a no-op.
    expect(board.cancel(job.id)).toBe(false)
  })

  it('survives a cancel hook that throws', () => {
    const board = createJobBoard()
    const job = board.start('long', () => { throw new Error('kill failed') })
    expect(board.cancel(job.id)).toBe(true)
    expect(job.done).toBe(true)
  })

  it('cancels everything on teardown', () => {
    const board = createJobBoard()
    const a = board.start('a')
    const b = board.start('b')
    board.cancelAll()
    expect(a.done && b.done).toBe(true)
  })

  it('reaps finished jobs after the linger window', () => {
    let clock = 0
    const board = createJobBoard(() => clock)
    const job = board.start('x')
    job.finish(true)
    clock += 16 * 60 * 1000
    board.list()
    expect(board.get(job.id)).toBeUndefined()
  })

  // R59: the client's `offset` comes from `nextOffset`, which used to be the
  // array index. Once the ring drops from the head, that index stops moving
  // (length is pinned at MAX_LINES), so every later poll returns zero lines
  // even though the job is still writing. The tail that the ring was built to
  // protect is exactly what stops reaching the panel.
  it('keeps delivering new lines after the ring buffer wraps', () => {
    const board = createJobBoard()
    const job = board.start('noisy')
    let offset = 0
    const seen: string[] = []
    const poll = (): void => {
      const slice = readJobSlice(job, offset)
      if (slice.lines.length > 0) offset = slice.nextOffset
      seen.push(...slice.lines)
    }
    for (let i = 0; i < 2_005; i += 1) {
      job.push('line-' + i)
      poll()
    }
    for (let i = 2_005; i < 2_020; i += 1) {
      job.push('line-' + i)
      poll()
    }
    // Polling after every push must reproduce the whole stream in order,
    // including the 20 lines written AFTER the first ring drop. A prefix-only
    // check would still pass if the cursor silently stopped at the cap.
    expect(seen).toEqual(Array.from({ length: 2_020 }, (_, i) => 'line-' + i))
  })

  it('advances the cursor past the cap and returns only the retained tail', () => {
    const board = createJobBoard()
    const job = board.start('noisy')
    for (let i = 0; i < 2_010; i += 1) job.push('line-' + i)
    const slice = readJobSlice(job, 2_000)
    expect(slice.nextOffset).toBe(2_010)
    expect(slice.lines.length).toBe(10)
    expect(slice.lines[0]).toBe('line-2000')
    expect(slice.lines.at(-1)).toBe('line-2009')
  })

  it('a client that never polled gets the retained window, not a stuck cursor', () => {
    const board = createJobBoard()
    const job = board.start('noisy')
    for (let i = 0; i < 2_050; i += 1) job.push('line-' + i)
    const slice = readJobSlice(job, 0)
    expect(slice.lines.length).toBe(2_000)
    expect(slice.lines[0]).toBe('line-50')
    expect(slice.nextOffset).toBe(2_050)
  })

  it('does not advance the sequence for pushes after completion', () => {
    const board = createJobBoard()
    const job = board.start('x')
    job.finish(true)
    job.push('late')
    expect(readJobSlice(job, 0).nextOffset).toBe(0)
  })

  // R60: /job calls get(id), the panel never calls /jobs (list()). If get()
  // does not reap, an expired finished job stays in the Map forever AND
  // keeps answering 200 — the auto-expiry in this module's own header is a
  // promise that the only live polling path never keeps.
  it('reaps an expired finished job on the /job polling path without a list() call', () => {
    let clock = 0
    const board = createJobBoard(() => clock)
    const expired = board.start('expired')
    expired.push('tail')
    expired.finish(true)
    const running = board.start('running')
    clock += 16 * 60 * 1000
    expect(board.get(expired.id)).toBeUndefined()
    expect(board.get(running.id)).toBe(running)
  })
})
