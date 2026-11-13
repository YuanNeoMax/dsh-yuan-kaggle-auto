/**
 * src/client/index.tsx — the "Kaggle 自动参赛" settings section.
 *
 * Reads and writes the plugin's own Loader entry through
 * `remote.settings.describe() / mutate()`; every field is volatile, so a save
 * reaches the next engine call without a remount. Live status and the
 * one-click actions come from the host routes in ../routes.ts.
 *
 * Visual rules this file follows, because they are easy to break silently:
 *   - two weights only (default and `font-medium`) — the shell has no 600;
 *   - colours only from the semantic variables, never a literal;
 *   - one bounded box, dividers inside it;
 *   - no emoji anywhere, every glyph is drawn in ./icons.ts;
 *   - a status row is a grid, not `justify-between`, so it cannot overflow at
 *     a narrow sidebar.
 *
 * Interaction rules, same reason:
 *   - a running job is cancellable, and the panel keeps its id to do it;
 *   - every state that changes without a click announces itself (aria-live);
 *   - motion is limited to colour / transform transitions and is dropped
 *     entirely under prefers-reduced-motion.
 */
import * as React from 'react'
// Import the schemastery-free core: ../config.ts pulls in a host-only peer
// that has no row in the web client module table and breaks web boot.
import { DEFAULTS, ENTRY_ID, LLM_PROVIDERS, resolveConfig, type Settings } from '../config-core.ts'
import { GLYPHS, MARK_SVG, glyphCss, type GlyphName } from './icons.ts'
import { summariseBoard, type BoardRow } from './board.ts'

interface Result<T> {
  ok: boolean
  error?: { message: string }
  value?: T
}

interface FieldView {
  path: (string | number)[]
  kind?: string
  title?: string
  description?: string
  required?: boolean
  enum?: Array<string | number>
  min?: number
  max?: number
  step?: number
  role?: string
}

interface NamespaceView {
  ns: string
  fields?: FieldView[]
  revision?: number
  values?: Record<string, unknown>
}

interface ClientContext {
  effect(fn: () => () => void, label?: string): void
  slots: {
    inject(name: string, fn: () => unknown): void
    register(options: Record<string, unknown>, render: () => unknown): unknown
  }
  remote?: {
    settings: {
      describe(): Promise<Result<{ writable: boolean; namespaces: NamespaceView[] }>>
      mutate(ns: string, ops: Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }>, expectedRevision?: number): Promise<Result<unknown>>
    }
  }
  /** Optional: lets the panel call its own host routes with the session cookie. */
  fetch?(input: string, init?: RequestInit): Promise<Response>
}

type Draft = Record<string, string | boolean | number>

type FieldKind = 'text' | 'number' | 'bool' | 'select' | 'secret'
type GroupId = 'env' | 'llm' | 'behaviour'

const SECTION_LABEL = 'Kaggle 自动参赛'
const BASE = '/api/yuan-kaggle'

/**
 * One source of truth for what the panel shows.
 *
 * `group` decides which disclosure a field lives in; the flat list is still
 * what `save()` walks, so adding a field here is enough to make it persist —
 * forgetting it in a second place is how a settings screen silently drops one.
 */
const FIELD_ORDER: Array<{ key: keyof Settings; label: string; hint: string; kind: FieldKind; group: GroupId }> = [
  { key: 'pythonPath', label: 'Python 解释器', hint: '留空自动探测。填绝对路径可指定某个环境。', kind: 'text', group: 'env' },
  { key: 'venvDir', label: '引擎环境目录', hint: '留空用 <DSH_HOME>/kaggle-auto/venv。', kind: 'text', group: 'env' },
  { key: 'workRoot', label: '工作目录', hint: '比赛数据与运行产物所在目录。留空用 <DSH_HOME>/kaggle-auto/work。', kind: 'text', group: 'env' },
  { key: 'kaggleCliPath', label: 'Kaggle CLI', hint: '留空用引擎环境里安装的那个。填了会真的用它，不存在就报错。', kind: 'text', group: 'env' },
  { key: 'llmProvider', label: 'LLM 通道', hint: 'auto 会复用 DSH 已配置的通道，通常不需要填 key。', kind: 'select', group: 'llm' },
  { key: 'llmBaseUrl', label: 'LLM Base URL', hint: 'OpenAI 兼容端点。留空沿用通道默认。', kind: 'text', group: 'llm' },
  { key: 'llmModel', label: 'LLM 模型', hint: '留空沿用通道默认模型。', kind: 'text', group: 'llm' },
  { key: 'llmApiKey', label: 'LLM API Key', hint: '留空复用宿主的凭据。填了会覆盖。', kind: 'secret', group: 'llm' },
  { key: 'uploadProxy', label: '上传代理', hint: '只用于 Kaggle 提交时访问 Google 存储。留空自动探测本机常见端口。', kind: 'text', group: 'llm' },
  { key: 'threads', label: '线程数', hint: 'LightGBM 在部分机器上多线程会挂住，默认 1。', kind: 'number', group: 'behaviour' },
  { key: 'maxRounds', label: '迭代轮数上限', hint: 'kaggle_run 的默认轮数。', kind: 'number', group: 'behaviour' },
  { key: 'autoSubmit', label: '允许 agent 自行提交', hint: '仅表示 agent 可以决定调用提交，不会跳过确认。', kind: 'bool', group: 'behaviour' },
  { key: 'requireConfirm', label: '提交前需要确认', hint: '开启时，提交必须带 confirm: true。建议保持开启。', kind: 'bool', group: 'behaviour' },
  { key: 'egoAssist', label: '启用 ego 协助', hint: '安装 ego 后，需要点按钮的场景交给浏览器工具。', kind: 'bool', group: 'behaviour' },
  { key: 'egoVersion', label: 'ego 安装版本', hint: '一键安装 ego 时使用的版本范围。', kind: 'text', group: 'behaviour' },
  { key: 'skillBridgeDir', label: 'skill 桥接目录', hint: '可选。留空即禁用桥接，核心流程不受影响。', kind: 'text', group: 'behaviour' },
  { key: 'sandboxEnabled', label: '候选代码沙箱', hint: '仅 Windows 生效，非 Windows 自动忽略。', kind: 'bool', group: 'behaviour' },
]

const GROUPS: Array<{ id: GroupId; title: string; note: string; open: boolean }> = [
  { id: 'behaviour', title: '行为与安全', note: '提交门、沙箱、迭代上限', open: true },
  { id: 'llm', title: '模型通道', note: '留空即复用 DSH 已配置的通道', open: false },
  { id: 'env', title: '运行环境', note: '解释器、venv、工作目录与 CLI', open: false },
]

interface StatusItem {
  id: string
  label: string
  level: 'ok' | 'warn' | 'missing'
  detail?: string
  fix?: string
}

interface StatusPayload {
  ok: boolean
  ready: boolean
  items: StatusItem[]
  paths: { venvDir: string; workRoot: string; engineDir: string }
  ego?: { available: boolean }
}

interface JobPayload {
  ok: boolean
  id?: string
  kind?: string
  lines?: string[]
  nextOffset?: number
  done?: boolean
  succeeded?: boolean
  error?: string
}

const LEVEL_GLYPH: Record<StatusItem['level'], GlyphName> = {
  ok: 'ok',
  warn: 'warn',
  missing: 'miss',
}

const LEVEL_TONE: Record<StatusItem['level'], string> = {
  ok: 'text-label',
  warn: 'text-warn',
  missing: 'text-danger',
}

/** Actions the panel can start. `label` is also the busy text source. */
const ACTIONS: Array<{ kind: string; path: string; label: string; primary?: boolean; body?: unknown }> = [
  { kind: 'setup', path: BASE + '/setup', label: '初始化环境', primary: true, body: { force: false } },
  { kind: 'doctor', path: BASE + '/doctor', label: '体检' },
  { kind: 'install-ego', path: BASE + '/install-ego', label: '安装 ego' },
  { kind: 'install-skill', path: BASE + '/install-skill', label: 'skill 桥接' },
  { kind: 'smoke', path: BASE + '/smoke', label: '跑通演练' },
]

function draftFrom(settings: Settings): Draft {
  const draft: Draft = {}
  for (const field of FIELD_ORDER) {
    const value = settings[field.key]
    draft[field.key] = typeof value === 'boolean' || typeof value === 'number' ? value : String(value ?? '')
  }
  return draft
}

/** Turn the draft back into settings the host can persist. */
function settingsFromDraft(draft: Draft): Settings {
  const base: Record<string, unknown> = { ...DEFAULTS }
  for (const field of FIELD_ORDER) {
    const value = draft[field.key]
    if (field.kind === 'bool') base[field.key] = value === true
    else if (field.kind === 'number') {
      const numeric = typeof value === 'number' ? value : Number(String(value).trim())
      base[field.key] = Number.isFinite(numeric) ? numeric : DEFAULTS[field.key]
    } else base[field.key] = String(value ?? '')
  }
  return resolveConfig(base)
}

/** The fields whose draft value differs from what the host currently holds. */
function changedFields(saved: Settings, draft: Draft): string[] {
  const stored = draftFrom(saved)
  return FIELD_ORDER.filter((field) => stored[field.key] !== draft[field.key]).map((field) => field.key)
}

export function registerPanel(ctx: ClientContext): void {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.setAttribute('data-yuan-kaggle-auto', 'glyphs')
    style.textContent = glyphCss + '\n' + panelCss
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'yuan-kaggle-auto: glyph stylesheet')

  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: ENTRY_ID,
        order: 62,
        label: () => SECTION_LABEL,
      },
      () => React.createElement(Section, { ctx }),
    ),
  )
}

/**
 * The few rules that cannot be expressed as a utility class.
 *
 * Everything here manipulates a child of a `summary` (a pseudo-class state the
 * utility layer would have to guess at) or runs a keyframe. Colours still come
 * from the shell's variables, so a theme switch needs no change here.
 */
const panelCss = [
  '[data-ykg-group] > summary{list-style:none;cursor:pointer}',
  '[data-ykg-group] > summary::-webkit-details-marker{display:none}',
  '[data-ykg-chevron]{transition:transform .18s ease}',
  '[data-ykg-group][open] > summary [data-ykg-chevron]{transform:rotate(90deg)}',
  '[data-ykg-progress]{animation:ykg-slide 1.35s ease-in-out infinite}',
  '@keyframes ykg-slide{0%{transform:translateX(-110%)}100%{transform:translateX(320%)}}',
  '@media (prefers-reduced-motion: reduce){',
  '  [data-ykg-chevron]{transition:none}',
  '  [data-ykg-progress]{animation:none;transform:none;width:38%}',
  '}',
].join('\n')
function Section({ ctx }: { ctx: ClientContext }): React.ReactElement {
  const [writable, setWritable] = React.useState(true)
  const [revision, setRevision] = React.useState<number | undefined>(undefined)
  const [saved, setSaved] = React.useState<Settings>(DEFAULTS)
  const [draft, setDraft] = React.useState<Draft>(() => draftFrom(DEFAULTS))
  const [dirty, setDirty] = React.useState(false)
  const [status, setStatus] = React.useState<StatusPayload | undefined>(undefined)
  const [refreshing, setRefreshing] = React.useState(false)
  const [busy, setBusy] = React.useState<string>('')
  const [log, setLog] = React.useState<string[]>([])
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [slug, setSlug] = React.useState('')
  const [board, setBoard] = React.useState<{ rows?: BoardRow[]; error?: string } | undefined>(undefined)
  const [boardError, setBoardError] = React.useState('')

  const dirtyRef = React.useRef(false)
  dirtyRef.current = dirty
  /** The running job's id, so the panel can cancel it instead of waiting it out. */
  const jobRef = React.useRef('')
  const logRef = React.useRef<HTMLPreElement | null>(null)
  const noticeTimer = React.useRef<number | undefined>(undefined)

  const flash = React.useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2400)
  }, [])

  React.useEffect(() => () => {
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
  }, [])

  const load = React.useCallback(async () => {
    const result = await ctx.remote?.settings.describe()
    if (!result || !result.ok) {
      setError(result?.error?.message ?? '读取设置失败')
      return
    }
    setWritable(result.value?.writable !== false)
    const view = result.value?.namespaces.find((item) => item.ns === ENTRY_ID)
    setRevision(view?.revision)
    if (!dirtyRef.current) {
      const next = resolveConfig(view?.values ?? {})
      setSaved(next)
      setDraft(draftFrom(next))
    }
  }, [ctx])

  const refreshStatus = React.useCallback(async (showSpinner = false) => {
    if (!ctx.fetch) return
    if (showSpinner) setRefreshing(true)
    try {
      const response = await ctx.fetch(BASE + '/status')
      const payload = (await response.json()) as StatusPayload
      if (payload.ok) setStatus(payload)
      else setError('宿主返回了不可用的状态')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (showSpinner) setRefreshing(false)
    }
  }, [ctx])

  React.useEffect(() => {
    void load()
    void refreshStatus()
  }, [load, refreshStatus])

  // A log that does not follow its own tail is a log nobody scrolls.
  React.useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [log])

  const save = React.useCallback(async () => {
    const settings = settingsFromDraft(draft)
    const ops: Array<{ op: 'set'; path: string[]; value: unknown }> = []
    for (const field of FIELD_ORDER) ops.push({ op: 'set', path: [field.key], value: settings[field.key] })
    const result = await ctx.remote?.settings.mutate(ENTRY_ID, ops, revision)
    if (!result || !result.ok) {
      setError(result?.error?.message ?? '保存失败')
      return
    }
    setDirty(false)
    dirtyRef.current = false
    setSaved(settings)
    setError('')
    flash('已保存')
    void load()
    void refreshStatus()
  }, [ctx, draft, revision, load, refreshStatus, flash])

  /** Drop the draft back to whatever the host currently holds. */
  const revert = React.useCallback(() => {
    setDraft(draftFrom(saved))
    setDirty(false)
    dirtyRef.current = false
    setNotice('')
  }, [saved])

  const cancel = React.useCallback(async () => {
    const id = jobRef.current
    if (!id || !ctx.fetch) return
    try {
      await ctx.fetch(BASE + '/job/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      setLog((previous) => [...previous, '[已请求取消]'])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx])

  const runJob = React.useCallback(
    async (kind: string, path: string, body?: unknown) => {
      if (!ctx.fetch) {
        setError('宿主未提供 fetch，无法执行动作')
        return
      }
      setBusy(kind)
      setLog([])
      setError('')
      setNotice('')
      try {
        const response = await ctx.fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        })
        const started = (await response.json()) as { ok: boolean; jobId?: string; error?: string; command?: string; note?: string }
        if (!started.ok) {
          setError(started.error ?? '动作未能启动')
          return
        }
        if (started.command) {
          setLog(['需要手动执行：', started.command])
          return
        }
        const jobId = started.jobId
        if (!jobId) {
          setLog([started.note ?? '已完成'])
          void refreshStatus()
          return
        }
        jobRef.current = jobId
        // Poll until the job reports done. 500 ms keeps the log feeling live
        // without hammering the host; the cap is generous because venv creation
        // legitimately takes minutes.
        let offset = 0
        for (let tick = 0; tick < 2400; tick += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500))
          const poll = await ctx.fetch(BASE + '/job?id=' + encodeURIComponent(jobId) + '&offset=' + offset)
          const payload = (await poll.json()) as JobPayload
          if (!payload.ok) {
            setError(payload.error ?? '任务查询失败')
            break
          }
          if (payload.lines && payload.lines.length > 0) {
            offset = payload.nextOffset ?? offset + payload.lines.length
            const incoming = payload.lines
            setLog((previous) => [...previous, ...incoming].slice(-400))
          }
          if (payload.done) {
            flash(payload.succeeded === false ? '任务未通过' : '任务完成')
            void refreshStatus()
            break
          }
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        jobRef.current = ''
        setBusy((current) => (current === kind ? '' : current))
      }
    },
    [ctx, refreshStatus, flash],
  )

  /**
   * One-shot leaderboard read.
   *
   * Deliberately not a job: the engine answers in one round trip, and a panel
   * that has to poll for a read feels broken even when it is not. The same
   * numbers are also summarised into readable rows here, so the reader does not
   * have to parse JSON in a settings panel.
   */
  const queryLeaderboard = React.useCallback(async () => {
    if (!ctx.fetch) {
      setBoardError('宿主未提供 fetch，无法查询')
      return
    }
    const target = slug.trim()
    if (!target) {
      setBoardError('先填比赛标识，例如 titanic')
      return
    }
    setBusy('leaderboard')
    setBoardError('')
    try {
      const response = await ctx.fetch(BASE + '/leaderboard', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: target, top: 10 }),
      })
      const payload = (await response.json()) as Record<string, unknown> & {
        ok?: boolean
        error?: string
        hint?: string
      }
      if (!payload.ok) {
        setBoard(undefined)
        setBoardError([payload.error, payload.hint].filter(Boolean).join(' · ') || '查询失败')
        return
      }
      setBoard({ rows: summariseBoard(payload) })
    } catch (cause) {
      setBoard(undefined)
      setBoardError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy((current) => (current === 'leaderboard' ? '' : current))
    }
  }, [ctx, slug])

  const statusRows = status?.items ?? []
  const ready = status?.ready === true
  const pending = changedFields(saved, draft)
  const running = busy !== '' && busy !== 'leaderboard'

  return (
    <div className="bg-layer border border-line rounded-lg text-label">
      <div className="px-4 pt-4 pb-3">
        <PanelHeader
          ready={ready}
          probing={status === undefined && error === ''}
          busy={busy !== ''}
          refreshing={refreshing}
          onRefresh={() => void refreshStatus(true)}
        />
      </div>

      {running && (
        <div className="h-0.5 w-full overflow-hidden bg-layer-2" role="progressbar" aria-label="任务进行中">
          <div
            data-ykg-progress
            className="h-full w-1/3 rounded-full"
            style={{ background: 'var(--dsw-alias-button-primary-fill)' }}
          />
        </div>
      )}

      <div className="divide-y divide-line border-t border-line">
        <section className="px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {ACTIONS.map((action) => (
              <Button
                key={action.kind}
                label={action.label}
                variant={action.primary === true ? 'primary' : 'secondary'}
                busy={busy === action.kind}
                disabled={busy !== '' && busy !== action.kind}
                onClick={() => void runJob(action.kind, action.path, action.body)}
              />
            ))}
            {running && (
              <Button label="取消" variant="ghost" busy={false} onClick={() => void cancel()} />
            )}
          </div>
          <p className="text-muted text-sm mt-2">
            初始化会创建独立 venv 并安装 pandas / numpy / scikit-learn / lightgbm / kaggle，只需一次。之后命中标记即秒回。
          </p>
          <p className="text-muted text-sm mt-1">
            「跑通演练」用内置夹具真跑一遍 prepare→baseline→write-sub→validate，
            不联网、不提交、不消耗配额。第一次用之前先跑它，能确认这条管线在本机确实通。
          </p>
        </section>

        <section className="px-4 py-4">
          <SectionTitle title="状态" note={status === undefined ? '' : ready ? '全部就绪' : '有未就绪项'} />
          {statusRows.length === 0 ? (
            <p className="text-muted text-sm">尚未探测。点「体检」刷新。</p>
          ) : (
            <div className="divide-y divide-line">
              {statusRows.map((item) => (
                <StatusRow key={item.id} item={item} />
              ))}
            </div>
          )}
          {status && (
            <dl className="grid grid-cols-1 gap-1 mt-3 text-sm @[30rem]:grid-cols-[auto_1fr] @[30rem]:gap-x-3">
              <dt className="text-muted">工作目录</dt>
              <dd className="text-label break-all">{status.paths.workRoot}</dd>
              <dt className="text-muted">引擎环境</dt>
              <dd className="text-label break-all">{status.paths.venvDir}</dd>
            </dl>
          )}
        </section>

        <section className="px-4 py-4">
          <SectionTitle title="查排行" note="差 0.0005 值得再跑一轮，差 0.05 不如换方向" />
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && slug.trim() !== '' && busy === '') void queryLeaderboard()
              }}
              placeholder="比赛标识，如 titanic"
              aria-label="比赛标识"
              spellCheck={false}
              className="bg-page border border-line rounded-md px-2 py-1 text-sm text-label min-w-0 flex-1 basis-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:border-accent transition-colors"
            />
            <Button
              label="查询"
              variant="secondary"
              busy={busy === 'leaderboard'}
              disabled={busy !== '' || slug.trim() === ''}
              onClick={() => void queryLeaderboard()}
            />
          </div>
          {board && (
            <div className="mt-3 divide-y divide-line border-t border-line">
              {(board.rows ?? []).map((row) => (
                <div
                  key={row.label}
                  className="grid grid-cols-1 gap-y-0.5 py-1.5 text-sm text-label @[24rem]:grid-cols-[auto_1fr] @[24rem]:gap-x-3"
                >
                  <span className="text-muted">{row.label}</span>
                  <span className={row.caveat === true ? 'break-words text-muted @[24rem]:text-right' : 'break-words tabular-nums @[24rem]:text-right'}>
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          )}
          {boardError !== '' && <p className="text-danger text-sm mt-2 break-words">{boardError}</p>}
        </section>

        <section className="px-4 py-4">
          <SectionTitle title="配置" note={writable ? '' : '当前设置只读'} />
          <div>
            {GROUPS.map((group) => (
              <FieldGroup
                key={group.id}
                title={group.title}
                note={group.note}
                open={group.open}
                fields={FIELD_ORDER.filter((field) => field.group === group.id)}
                draft={draft}
                disabled={!writable}
                onChange={(key, value) => {
                  setDirty(true)
                  dirtyRef.current = true
                  setNotice('')
                  setDraft((previous) => ({ ...previous, [key]: value }))
                }}
              />
            ))}
          </div>
        </section>

        {(log.length > 0 || busy !== '' || error !== '' || notice !== '') && (
          <section className="px-4 py-4">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <div className="text-sm text-muted">日志</div>
              <span className="text-muted text-xs min-w-0" aria-live="polite">
                {busy !== '' ? '运行中' : notice}
              </span>
              <div className="ml-auto flex items-center gap-1">
                <Button
                  label="复制"
                  variant="ghost"
                  small
                  busy={false}
                  disabled={log.length === 0}
                  onClick={() => { void copyLog(log) }}
                />
                <Button label="清空" variant="ghost" small busy={false} disabled={log.length === 0} onClick={() => setLog([])} />
              </div>
            </div>
            {error !== '' && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-line-2 px-2 py-1.5 mb-2">
                <span className="shrink-0 mt-0.5 text-danger" data-ykg-glyph="warn" aria-hidden="true" />
                <span className="text-danger text-sm break-words min-w-0">{error}</span>
              </div>
            )}
            <pre
              ref={logRef}
              className="bg-page border border-line rounded-md px-2 py-1.5 text-xs font-mono text-label max-h-64 overflow-auto whitespace-pre-wrap break-words"
            >
              {log.length === 0 ? '（等待输出…）' : log.join('\n')}
            </pre>
          </section>
        )}
      </div>

      {dirty && (
        <div
          data-ykg-save
          className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-line bg-layer-2 px-4 py-2.5 rounded-b-lg"
        >
          <span className="text-label text-sm min-w-0">
            {pending.length === 0 ? '有未保存的修改' : pending.length + ' 项未保存'}
          </span>
          <div className="ml-auto flex items-center gap-1 shrink-0">
            <Button label="还原" variant="ghost" small busy={false} onClick={revert} />
            <Button label="保存" variant="primary" small busy={false} disabled={!writable} onClick={() => void save()} />
          </div>
        </div>
      )}
    </div>
  )
}

async function copyLog(lines: string[]): Promise<void> {
  try {
    await navigator.clipboard?.writeText(lines.join('\n'))
  } catch {
    // Clipboard permission is not something a settings panel should fight over;
    // the text is on screen and selectable either way.
  }
}

function PanelHeader(props: {
  ready: boolean
  probing: boolean
  busy: boolean
  refreshing: boolean
  onRefresh: () => void
}): React.ReactElement {
  const tone: StatusItem['level'] = props.probing ? 'missing' : props.ready ? 'ok' : 'warn'
  const label = props.probing ? '探测中' : props.ready ? '就绪' : '待初始化'
  return (
    <div className="flex items-start gap-3">
      <span
        className="shrink-0 w-6 h-6 mt-0.5 text-label"
        aria-hidden="true"
        style={{
          background: 'currentColor',
          WebkitMask: 'url("data:image/svg+xml,' + MARK_SVG.replace(/\s+/g, ' ').replace(/#/g, '%23') + '") center/contain no-repeat',
          mask: 'url("data:image/svg+xml,' + MARK_SVG.replace(/\s+/g, ' ').replace(/#/g, '%23') + '") center/contain no-repeat',
        } as React.CSSProperties}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-label font-medium">Kaggle 自动参赛</h3>
          <span className="inline-flex items-center gap-1 rounded-full border border-line-2 px-1.5">
            <span className={LEVEL_TONE[tone]} data-ykg-glyph={LEVEL_GLYPH[tone]} aria-hidden="true" />
            <span className="text-muted text-xs">{label}</span>
          </span>
        </div>
        <p className="text-muted text-sm mt-0.5">
          下载数据、切分验证集、跑基线、LLM 迭代特征、融合、校验、提交、读回榜分，全流程交给 AI。
        </p>
      </div>
      <Button label="刷新" variant="ghost" small busy={props.refreshing} disabled={props.busy} onClick={props.onRefresh} />
    </div>
  )
}

function SectionTitle({ title, note }: { title: string; note: string }): React.ReactElement {
  return (
    <div className="flex items-baseline gap-2 mb-2 flex-wrap">
      <div className="text-sm text-label font-medium">{title}</div>
      {note !== '' && <div className="text-muted text-xs min-w-0">{note}</div>}
    </div>
  )
}

function StatusRow({ item }: { item: StatusItem }): React.ReactElement {
  return (
    <div className="grid grid-cols-[16px_1fr] gap-x-3 gap-y-0.5 py-2 @[30rem]:grid-cols-[16px_8rem_1fr]">
      <span className={LEVEL_TONE[item.level]} data-ykg-glyph={LEVEL_GLYPH[item.level]} aria-hidden="true" />
      <span className="text-label text-sm">{item.label}</span>
      <span className="text-muted text-sm break-words @[30rem]:col-start-3">
        {item.detail ?? ''}
        {item.level !== 'ok' && item.fix ? <> · {item.fix}</> : null}
      </span>
    </div>
  )
}

function FieldGroup(props: {
  title: string
  note: string
  open: boolean
  fields: typeof FIELD_ORDER
  draft: Draft
  disabled: boolean
  onChange: (key: keyof Settings, value: string | boolean | number) => void
}): React.ReactElement {
  return (
    <details data-ykg-group open={props.open} className="group border-t border-line first:border-t-0">
      <summary className="flex items-center gap-2 py-2 px-1 -mx-1 rounded-md hover:bg-hover">
        <span data-ykg-chevron className="shrink-0 text-muted" data-ykg-glyph="arrow" aria-hidden="true" />
        <span className="text-sm text-label font-medium">{props.title}</span>
        <span className="text-muted text-xs min-w-0 truncate">{props.note}</span>
      </summary>
      <div className="grid grid-cols-1 gap-3 pb-3 pt-1 @[34rem]:grid-cols-2">
        {props.fields.map((field) => (
          <Field
            key={field.key}
            label={field.label}
            hint={field.hint}
            kind={field.kind}
            value={props.draft[field.key] ?? (field.kind === 'bool' ? false : '')}
            disabled={props.disabled}
            onChange={(value) => props.onChange(field.key, value)}
          />
        ))}
      </div>
    </details>
  )
}

const INPUT_CLASS =
  'bg-page border border-line rounded-md px-2 py-1 text-sm text-label w-full disabled:opacity-60 ' +
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:border-accent transition-colors'

function Field(props: {
  label: string
  hint: string
  kind: FieldKind
  value: string | boolean | number
  disabled: boolean
  onChange: (value: string | boolean | number) => void
}): React.ReactElement {
  const id = React.useId()
  const [revealed, setRevealed] = React.useState(false)

  if (props.kind === 'bool') {
    return (
      <div className="min-w-0 flex items-start gap-3 py-0.5">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="block text-sm text-label">
            {props.label}
          </label>
          <p className="text-muted text-xs mt-0.5 break-words">{props.hint}</p>
        </div>
        <Switch id={id} on={props.value === true} disabled={props.disabled} onChange={props.onChange} />
      </div>
    )
  }

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm text-label">
        {props.label}
      </label>
      {props.kind === 'select' ? (
        <select
          id={id}
          value={String(props.value ?? '')}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.target.value)}
          className={INPUT_CLASS + ' mt-1'}
        >
          {LLM_PROVIDERS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : props.kind === 'secret' ? (
        <div className="flex items-center gap-1 mt-1">
          <input
            id={id}
            type={revealed ? 'text' : 'password'}
            value={String(props.value ?? '')}
            disabled={props.disabled}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => props.onChange(event.target.value)}
            className={INPUT_CLASS + ' font-mono'}
          />
          <button
            type="button"
            aria-pressed={revealed}
            disabled={props.disabled}
            onClick={() => setRevealed((previous) => !previous)}
            className="shrink-0 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-hover hover:text-label transition-colors disabled:opacity-50"
          >
            {revealed ? '隐藏' : '显示'}
          </button>
        </div>
      ) : (
        <input
          id={id}
          type={props.kind === 'number' ? 'number' : 'text'}
          inputMode={props.kind === 'number' ? 'numeric' : undefined}
          value={String(props.value ?? '')}
          disabled={props.disabled}
          spellCheck={false}
          onChange={(event) => {
            // Keep the raw string so a cleared number field stays empty instead
            // of snapping to 0 while the reader is still typing.
            props.onChange(event.target.value)
          }}
          className={INPUT_CLASS + ' mt-1'}
        />
      )}
      <p className="text-muted text-xs mt-1 break-words">{props.hint}</p>
    </div>
  )
}

/**
 * A real switch, not a styled checkbox.
 *
 * `role="switch"` + `aria-checked` is what a screen reader announces, and the knob
 * moves with a transform so the animation cannot reflow the row it sits in.
 */
function Switch(props: {
  id: string
  on: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}): React.ReactElement {
  const track = props.on
    ? 'border-transparent bg-[var(--dsw-alias-button-primary-fill)]'
    : 'border-line-2 bg-page hover:bg-hover'
  const knob = props.on
    ? 'bg-[var(--dsw-alias-label-primary-foreground)]'
    : 'bg-label opacity-45'
  return (
    <button
      id={props.id}
      type="button"
      role="switch"
      aria-checked={props.on}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
      className={
        'relative shrink-0 mt-1 h-5 w-9 rounded-full border transition-colors duration-150 ' +
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 ' +
        track
      }
    >
      <span
        aria-hidden="true"
        className={'absolute top-1/2 left-0 h-3.5 w-3.5 rounded-full transition-transform duration-150 ' + knob}
        style={{ transform: 'translate(' + (props.on ? '20px' : '2px') + ', -50%)' }}
      />
    </button>
  )
}

function Button(props: {
  label: string
  onClick: () => void
  busy: boolean
  variant?: 'primary' | 'secondary' | 'ghost'
  disabled?: boolean
  small?: boolean
}): React.ReactElement {
  const variant = props.variant ?? 'secondary'
  const size = props.small === true ? 'px-2 py-1 text-xs' : 'px-3 py-1.5 text-sm'
  const tone =
    variant === 'primary'
      ? 'border border-transparent bg-[var(--dsw-alias-button-primary-fill)] text-[var(--dsw-alias-label-primary-foreground)]'
      : variant === 'ghost'
        ? 'border border-transparent text-muted hover:text-label hover:bg-hover'
        : 'border border-line-2 text-label hover:bg-hover'
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled === true}
      aria-busy={props.busy}
      className={
        'inline-flex items-center gap-1.5 rounded-md transition-colors duration-150 disabled:opacity-50 ' +
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
        size + ' ' + tone
      }
    >
      {props.busy && <span className="text-current" data-ykg-glyph="spin" aria-hidden="true" />}
      {props.label}
    </button>
  )
}

export const BETA = false
export const GLYPH_NAMES = Object.keys(GLYPHS)

/**
 * Cordis plugin surface for the web boot graph.
 *
 * The Loader registers every client row with `ctx.plugin(moduleExports)`, so the
 * bundle MUST expose `apply`. Exporting only `registerPanel` makes web boot fail
 * with `invalid plugin, expect function or object with an "apply" method`.
 * `slots` / `remote` are declared because the cordis getter trap throws on any
 * service the plugin did not list in `inject`.
 */
export const name = 'dsh-yuan-kaggle-auto'
export const inject: string[] = ['slots', 'remote']

export function apply(ctx: ClientContext): void {
  registerPanel(ctx)
}