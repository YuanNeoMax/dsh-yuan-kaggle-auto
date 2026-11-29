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
import { validateFieldValue } from './field-validation.ts'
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
  /** Non-strict dotted-service lookup; avoids the remote.settings strict-inject trap. */
  get?(name: string): unknown
  /** Optional: lets the panel call its own host routes with the session cookie. */
  fetch?(input: string, init?: RequestInit): Promise<Response>
}

type SettingsService = NonNullable<ClientContext['remote']>['settings']

/**
 * Accessing ctx.remote.settings directly trips Cordis strict-inject trap
 * ("cannot get property remote.settings without inject"). The dotted service
 * must be fetched non-strictly via ctx.get, like dsh-bookmarks does.
 */
function settingsService(ctx: ClientContext): SettingsService | undefined {
  const raw = ctx.get?.('remote.settings')
  if (!raw || typeof raw !== 'object') return undefined
  const candidate = raw as Partial<SettingsService>
  if (typeof candidate.describe !== 'function' || typeof candidate.mutate !== 'function') return undefined
  return candidate as SettingsService
}

type Draft = Record<string, string | boolean | number>

type FieldKind = 'text' | 'number' | 'bool' | 'select' | 'secret'
type GroupId = 'env' | 'llm' | 'behaviour'

const SECTION_LABEL = 'Kaggle 自动参赛'
import { summarizeObservation, type ObservationView } from '../observe-view.ts'
import type { Observation } from '../observe.ts'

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

const GROUPS: Array<{ id: GroupId; title: string; note: string; open: boolean; glyph: GlyphName }> = [
  { id: 'behaviour', title: '行为与安全', note: '提交门、沙箱、迭代上限', open: true, glyph: 'gear' },
  { id: 'llm', title: '模型通道', note: '留空即复用 DSH 已配置的通道', open: false, glyph: 'bolt' },
  { id: 'env', title: '运行环境', note: '解释器、venv、工作目录与 CLI', open: false, glyph: 'box' },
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

/**
 * Actions the panel can start. `label` is also the busy text source.
 *
 * They are cards, not a button row: five unlabelled buttons put the decision on
 * a one-word hint, and "初始化环境" vs "体检" is exactly the pair a new reader
 * cannot tell apart. The hint is the sentence that makes the choice obvious.
 */
const ACTIONS: Array<{
  kind: string
  path: string
  label: string
  hint: string
  glyph: GlyphName
  primary?: boolean
  /** Optional component: the pipeline runs without it. */
  optional?: boolean
  body?: unknown
}> = [
  {
    kind: 'setup',
    path: BASE + '/setup',
    label: '初始化环境',
    hint: '建 venv、装 pandas 与 lightgbm。只需一次，命中标记后秒回。',
    glyph: 'bolt',
    primary: true,
    body: { force: false },
  },
  {
    kind: 'doctor',
    path: BASE + '/doctor',
    label: '体检',
    hint: '逐项查依赖、凭据、模型通道与隔离层，不动任何东西。',
    glyph: 'pulse',
  },
  {
    kind: 'smoke',
    path: BASE + '/smoke',
    label: '跑通演练',
    hint: '内置夹具整链跑一遍，不联网、不提交、不耗配额。',
    glyph: 'play',
  },
  {
    kind: 'install-ego',
    path: BASE + '/install-ego',
    label: '安装 ego',
    hint: '需要点网页按钮的场景交给浏览器工具。',
    glyph: 'box',
    optional: true,
  },
  {
    kind: 'install-skill',
    path: BASE + '/install-skill',
    label: 'skill 桥接',
    hint: '只返回克隆命令由你执行，不自动装。',
    glyph: 'link',
    optional: true,
  },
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

/**
 * One comparable spelling for a draft value.
 *
 * The editor always writes what the input element gave it — a STRING, including
 * for numeric fields (keeping the raw text is what lets a reader clear the box
 * without it snapping to 0). `draftFrom` keeps numbers as numbers. Comparing
 * those two representations directly made every numeric field permanently
 * "changed": typing 1 over the existing 1 still reported "1 项未保存" and kept
 * the save bar up for a save that had nothing to write. Compare the canonical
 * text instead, and keep booleans as booleans (a switch never yields "false").
 */
function editableValue(value: string | number | boolean | undefined): string | boolean {
  return typeof value === 'boolean' ? value : String(value ?? '')
}

/** The fields whose draft value differs from what the host currently holds. */
function changedFields(saved: Settings, draft: Draft): string[] {
  const stored = draftFrom(saved)
  return FIELD_ORDER
    .filter((field) => editableValue(stored[field.key]) !== editableValue(draft[field.key]))
    .map((field) => field.key)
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
  // The panel measures itself, not the window: the settings dialog is roughly 600px inside a wider shell, so a viewport breakpoint would read the wrong number.
  '[data-ykg-root]{container-type:inline-size}',
  // The host compiles utility classes at runtime; if flex-col is missing from its
  // engine the sections/actions render sideways (user m02006). Force the axis
  // here so the layout never depends on a class the shell may not ship.
  '[data-ykg-sections],[data-ykg-actions],[data-ykg-optional]{display:flex;flex-direction:column}',
  // Buttons get justify-content:center from the host reset; without a utility
  // engine compiling justify-start/text-left the card text centers (m02081).
  // The host reset gives native <button> an opaque fill and a visible frame;
  // quiet controls must override both (m02297).
  '[data-ykg-tab],[data-ykg-card],[data-ykg-quiet="true"]{background:transparent;border:0}',
  '[data-ykg-card]{justify-content:flex-start;text-align:left}',
  '[data-ykg-card] > span:last-child{flex:1;min-width:0}',
  '[data-ykg-section-title]{display:flex;gap:.5rem;align-items:baseline;flex-wrap:wrap;margin-bottom:.5rem}',
  // OpenCode-style flat layout: hairline-separated sections, no card surfaces;
  // each config field is one row with label left and control right (user m02112).
  // Plain CSS because the host utility compiler may not ship these classes (m02006).
  '[data-ykg-tabs]{display:flex;flex-wrap:wrap}',
  '[data-ykg-tab]{border:0}',
  '[data-ykg-tab]{border-bottom:2px solid transparent;padding:.35rem .75rem}',
  '[data-ykg-tab][aria-selected=true]{border-bottom-color:var(--dsw-alias-button-primary-fill)}',
  '[data-ykg-sections] > section + section{border-top:1px solid var(--dsw-elevation-stroke-color)}',
  '[data-ykg-field-list]{display:flex;flex-direction:column;gap:.75rem;padding:.25rem 0}',
  '[data-ykg-field]{display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;padding:.45rem 0}',
  '[data-ykg-field-main]{flex:1;min-width:0}',
  '[data-ykg-field-control]{width:auto;flex-shrink:0;min-width:11rem}',
  // Container queries mirrored as plain CSS: whether the host's utility
  // engine ships the @[30rem]: variant is not something this plugin can
  // know at build time, and a single-column fallback would waste the
  // width the settings dialog actually has.
  '@container (min-width: 30rem){[data-ykg-optional]{gap:.75rem}[data-ykg-paths]{grid-template-columns:auto 1fr;column-gap:.75rem}[data-ykg-status-row]{grid-template-columns:16px minmax(6rem,8rem) 1fr}}',
  '@container (min-width: 52rem){[data-ykg-actions]{gap:.75rem}}',
  '@container (min-width: 24rem){[data-ykg-board-row]{grid-template-columns:auto 1fr;column-gap:.75rem}}',
  '@container (min-width: 40rem){[data-ykg-log]{max-height:20rem}}',
  '[data-ykg-group] > summary{list-style:none;cursor:pointer}',
  '[data-ykg-group] > summary::-webkit-details-marker{display:none}',
  '[data-ykg-chevron]{transition:transform .18s ease}',
  '[data-ykg-group][open] > summary [data-ykg-chevron]{transform:rotate(90deg)}',
  // 抬一像素的悬停：比换背景色更能说明「整块都可以点」，而卡片本身就是按钮，
  // 所以 :disabled 时必须什么都不做 —— 抬起来却点不动是最糟的反馈。
  '[data-ykg-card]{transition:transform .16s ease,background-color .16s ease,border-color .16s ease}',
  '[data-ykg-card]:not(:disabled):hover{transform:translateY(-1px)}',
  '[data-ykg-card]:not(:disabled):active{transform:none}',
  '[data-ykg-save]{animation:ykg-save-in .18s ease-out}',
  '@keyframes ykg-save-in{0%{opacity:0;transform:translateY(6px)}100%{opacity:1;transform:none}}',
  '[data-ykg-group][open] > [data-ykg-group-body]{animation:ykg-reveal .18s ease-out}',
  '@keyframes ykg-reveal{0%{opacity:0;transform:translateY(-2px)}100%{opacity:1;transform:none}}',
  // 日志区自己滚，默认的粗滚动条会在 2px 边框里挤成一团。
  '[data-ykg-log]{scrollbar-width:thin;scrollbar-color:var(--dsw-elevation-stroke-color) transparent}',
  '[data-ykg-progress]{animation:ykg-slide 1.35s ease-in-out infinite}',
  '@keyframes ykg-slide{0%{transform:translateX(-110%)}100%{transform:translateX(320%)}}',
  '[data-ykg-live]{animation:ykg-pulse 1.25s ease-in-out infinite}',
  '@keyframes ykg-pulse{0%,100%{opacity:1}50%{opacity:.25}}',
  '@media (prefers-reduced-motion: reduce){',
  '  [data-ykg-chevron]{transition:none}',
  '  [data-ykg-card]{transition:none}',
  '  [data-ykg-card]:not(:disabled):hover{transform:none}',
  '  [data-ykg-save],[data-ykg-group][open] > [data-ykg-group-body]{animation:none}',
  '  [data-ykg-progress]{animation:none;transform:none;width:38%}',
  '  [data-ykg-live]{animation:none;opacity:1}',
  '}',
].join('\n')
type TabKey = 'start' | 'status' | 'board' | 'observe' | 'config' | 'log'

const TAB_ITEMS: { key: TabKey; title: string }[] = [
  { key: 'start', title: '开始' },
  { key: 'status', title: '状态' },
  { key: 'board', title: '查排行' },
  { key: 'observe', title: '观测' },
  { key: 'config', title: '配置' },
  { key: 'log', title: '日志' },
]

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
  // 字段级校验只在失焦后显示：一边打字一边报错是在打断输入，不是在帮忙。
  const [touched, setTouched] = React.useState<Record<string, boolean>>({})
  const [saving, setSaving] = React.useState(false)
  const [slug, setSlug] = React.useState('')
  const [board, setBoard] = React.useState<{ rows?: BoardRow[]; error?: string } | undefined>(undefined)
  const [boardError, setBoardError] = React.useState('')
  // ── 引擎会话观测 ──────────────────────────────────────────────────────
  const [obsSlugs, setObsSlugs] = React.useState<string[]>([])
  const [obsSlug, setObsSlug] = React.useState('')
  const [obs, setObs] = React.useState<ObservationView | undefined>(undefined)
  const [obsError, setObsError] = React.useState('')
  const [obsFollowing, setObsFollowing] = React.useState(true)
  // ── 当前跟随的输入框模型（宿主 agentDefaultModel）──────────────────────
  const [hostModel, setHostModel] = React.useState<{ provider: string; model: string; reasoningEffort?: string } | null>(null)
  const [activeTab, setActiveTab] = React.useState<TabKey>('start')
  const obsCursor = React.useRef(0)
  const obsRaw = React.useRef<Observation | undefined>(undefined)
  const obsPollRef = React.useRef<number | undefined>(undefined)

  const dirtyRef = React.useRef(false)
  dirtyRef.current = dirty
  /** The running job's id, so the panel can cancel it instead of waiting it out. */
  const jobRef = React.useRef('')
  /**
   * False once this panel is gone.
   *
   * A job poll loop runs up to 2400 ticks of 500 ms (20 minutes) and the reader
   * can close the settings dialog at any point; without this the loop keeps
   * asking the host for a job nobody is watching and sets state on an unmounted
   * component. The job itself keeps running — only the polling stops.
   */
  const mountedRef = React.useRef(true)
  const logRef = React.useRef<HTMLPreElement | null>(null)
  /** The failure banner itself, so a keyboard reader can tab to the reason. */
  const errorRef = React.useRef<HTMLDivElement | null>(null)
  const noticeTimer = React.useRef<number | undefined>(undefined)

  const flash = React.useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2400)
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (noticeTimer.current !== undefined) window.clearTimeout(noticeTimer.current)
    }
  }, [])

  React.useEffect(() => {
    // role="alert" announces the sentence once. A keyboard reader who missed
    // that announcement had no way back to it: the banner was not a tab stop.
    // Move focus only when a NEW error appears; clearing one must not steal it.
    if (error === '') return
    errorRef.current?.focus()
  }, [error])

  const load = React.useCallback(async () => {
    // describe() 走的是宿主 RPC，网络/序列化失败时是 reject 而不是 {ok:false}。
    // 没有这层 catch 时它变成一条未处理的 rejection：面板停在 DEFAULTS、
    // 保存按钮把默认值当用户配置写回去的路径都还在，而屏幕上没有任何原因。
    let result: Awaited<ReturnType<NonNullable<typeof ctx.remote>['settings']['describe']>> | undefined
    const service = settingsService(ctx)
    if (!service) {
      setError('设置服务不可用')
      return
    }
    try {
      result = await service.describe()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return
    }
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
    // A silent return here left the header spinning on "探测中" forever: no
    // status ever arrived, and the reason ("this host gave the panel no fetch")
    // was nowhere on screen. Say it, and let the header fall back to 未探测.
    if (!ctx.fetch) {
      setError('宿主未提供 fetch，无法读取状态')
      return
    }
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
  //
  // `log` alone is not enough: the <pre> lives inside the log tab, so while the
  // reader is on another tab every line arrives with logRef.current === null and
  // the scroll is skipped. Switching to the tab later did not re-run the effect,
  // so a finished job opened at scrollTop 0 — the oldest retained line, with no
  // further output coming to correct it. Depending on the tab makes the newly
  // mounted node get its tail.
  React.useEffect(() => {
    const node = logRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [log, activeTab])

  const save = React.useCallback(async () => {
    // 保存前把所有数值项标记为已检查，让被跳过的字段也显出错误。
    const allTouched: Record<string, boolean> = {}
    for (const field of FIELD_ORDER) allTouched[field.key] = true
    setTouched(allTouched)
    for (const field of FIELD_ORDER) {
      if (validateFieldValue(field.key, draft[field.key]) !== undefined) {
        setError('有字段超出允许范围，请修正后再保存')
        return
      }
    }
    setSaving(true)
    const settings = settingsFromDraft(draft)
    const ops: Array<{ op: 'set'; path: string[]; value: unknown }> = []
    for (const field of FIELD_ORDER) ops.push({ op: 'set', path: [field.key], value: settings[field.key] })
    let result: Awaited<ReturnType<NonNullable<typeof ctx.remote>['settings']['mutate']>> | undefined
    const service = settingsService(ctx)
    if (!service) {
      setSaving(false)
      setError('设置服务不可用')
      return
    }
    try {
      result = await service.mutate(ENTRY_ID, ops, revision)
    } catch (cause) {
      setSaving(false)
      setError(cause instanceof Error ? cause.message : String(cause))
      return
    }
    if (!result || !result.ok) {
      setSaving(false)
      setError(result?.error?.message ?? '保存失败')
      return
    }
    setSaving(false)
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
    setTouched({})
    setDirty(false)
    dirtyRef.current = false
    setNotice('')
  }, [saved])

  const cancel = React.useCallback(async () => {
    const id = jobRef.current
    // 静默 return 在这里意味着「点了取消，什么都没发生，也没有解释」：
    // 任务刚启动的那几百毫秒里 jobRef 还是空的，按钮却已经可以点了。
    if (!id) {
      setError('任务 id 还没拿到（刚启动的那一瞬间），稍后再点一次「取消任务」。')
      return
    }
    if (!ctx.fetch) {
      setError('宿主未提供 fetch，无法取消')
      return
    }
    try {
      const response = await ctx.fetch(BASE + '/job/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      // The route answers 200 { ok: true, cancelled } even when nothing was
      // stopped: `jobs.cancel` returns false for an unknown id or a job that
      // already finished. Reporting that as "[已请求取消]" told the reader a
      // long child had been halted while it kept running to completion.
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; cancelled?: boolean; error?: string }
      if (response.status === 401) {
        setError('会话已失效，无法取消任务；刷新页面后再试')
        return
      }
      if (payload.ok === false) {
        setError(payload.error ?? '取消请求未被接受')
        return
      }
      if (payload.cancelled !== true) {
        setError('任务已经结束或已被宿主回收，没有可取消的进程')
        return
      }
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
        let settled = false
        // A failed poll is not a timeout. Without this flag the `!settled`
        // branch below rewrote the real cause ("no such job: …") with the
        // 20-minute sentence, pointing the reader at waiting or cancelling a
        // job that no longer exists on the host.
        let failed = false
        for (let tick = 0; tick < 2400; tick += 1) {
          await new Promise((resolve) => setTimeout(resolve, 500))
          if (!mountedRef.current) return
          const poll = await ctx.fetch(BASE + '/job?id=' + encodeURIComponent(jobId) + '&offset=' + offset)
          const payload = (await poll.json()) as JobPayload
          if (!payload.ok) {
            failed = true
            setError(payload.error ?? '任务查询失败')
            break
          }
          if (payload.lines && payload.lines.length > 0) {
            offset = payload.nextOffset ?? offset + payload.lines.length
            const incoming = payload.lines
            setLog((previous) => [...previous, ...incoming].slice(-400))
          }
          if (payload.done) {
            settled = true
            flash(payload.succeeded === false ? '任务未通过' : '任务完成')
            void refreshStatus()
            break
          }
        }
        // 循环用尽却没有 done：以前这里什么都不说，转圈消失、日志停住，
        // 读者只知道「没动静了」，不知道任务还在宿主上跑。
        if (!settled && !failed && mountedRef.current) {
          setError('已经轮询 20 分钟仍未结束；任务可能还在宿主上运行，可以重新打开面板查看日志，或点「取消任务」。')
        }
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        jobRef.current = ''
        if (mountedRef.current) setBusy((current) => (current === kind ? '' : current))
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

  // ── 当前跟随的输入框模型：与引擎调用同一个源，定时刷新以便用户切换后自动更新 ──
  const fetchHostModel = React.useCallback(async () => {
    if (!ctx.fetch) return
    try {
      const response = await ctx.fetch(BASE + '/host-model')
      const payload = (await response.json()) as { ok?: boolean; selection?: { provider: string; model: string; reasoningEffort?: string } | null }
      if (payload.ok) setHostModel(payload.selection ?? null)
    } catch { /* 读取失败不影响面板 */ }
  }, [ctx])

  React.useEffect(() => {
    void fetchHostModel()
    const timer = window.setInterval(() => { void fetchHostModel() }, 3000)
    return () => { window.clearInterval(timer) }
  }, [fetchHostModel])

  // ── 引擎会话观测：只读取引擎旁路落盘的会话原文，绝不改动引擎状态 ──────
  const fetchObsSlugs = React.useCallback(async () => {
    if (!ctx.fetch) { setObsError('宿主未提供 fetch，无法读取观测'); return }
    try {
      const response = await ctx.fetch(BASE + '/observe/slugs')
      const payload = (await response.json()) as { ok?: boolean; slugs?: string[]; error?: string }
      if (!payload.ok) { setObsError(payload.error ?? '读取观测目录失败'); return }
      const list = payload.slugs ?? []
      setObsSlugs(list)
      setObsError('')
      setObsSlug((current) => (current && list.includes(current)) ? current : (list[0] ?? ''))
    } catch (cause) {
      setObsError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx])

  const pollObservation = React.useCallback(async (target: string, incremental: boolean) => {
    if (!ctx.fetch || !target) return
    try {
      const since = incremental ? obsCursor.current : 0
      const response = await ctx.fetch(BASE + '/observe?slug=' + encodeURIComponent(target) + '&since=' + String(since))
      const payload = (await response.json()) as Observation & { ok?: boolean; error?: string }
      if (!payload.ok) { setObsError(payload.error ?? '读取会话失败'); return }
      // 增量只回新事件：按 line 去重后并入缓存，游标绝对递增。
      const prev = obsRaw.current
      const events = incremental && prev
        ? [...prev.events, ...payload.events].filter((e, i, all) => all.findIndex((x) => x.line === e.line) === i)
        : payload.events
      // The server re-reads journal.json and iterate.json in full on every poll,
      // so `payload.nodes`/`payload.trials` are always the CURRENT tree. Keeping
      // the cached copies here froze both tables at the moment the tab opened:
      // new nodes never appeared and the headline CV never moved, while only the
      // event list grew. Only the events need merging (they are incremental).
      const merged: Observation = { ...payload, events }
      obsRaw.current = merged
      obsCursor.current = events.reduce((max, e) => Math.max(max, e.line), 0)
      setObs(summarizeObservation(merged))
      setObsError('')
    } catch (cause) {
      setObsError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [ctx])

  React.useEffect(() => {
    void fetchObsSlugs()
  }, [fetchObsSlugs])

  React.useEffect(() => {
    const target = obsSlug.trim()
    if (!target) { setObs(undefined); obsRaw.current = undefined; return }
    obsCursor.current = 0
    obsRaw.current = undefined
    void pollObservation(target, false)
  }, [obsSlug])  // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (!obsFollowing || !obsSlug.trim()) return
    obsPollRef.current = window.setInterval(() => { void pollObservation(obsSlug.trim(), true) }, 2000)
    return () => { if (obsPollRef.current !== undefined) window.clearInterval(obsPollRef.current) }
  }, [obsFollowing, obsSlug, pollObservation])

  const statusRows = status?.items ?? []
  const ready = status?.ready === true
  const pending = changedFields(saved, draft)
  /** Spelled out in the save bar: "3 项未保存" alone does not say which three. */
  const pendingNames = pending.map((key) => FIELD_ORDER.find((field) => field.key === key)?.label ?? key)
  const running = busy !== '' && busy !== 'leaderboard'
  // Two counts, one rule: what is still broken is what the reader came to fix,
  // so it is the number the header leads with when anything is off.
  const okCount = statusRows.filter((item) => item.level === 'ok').length
  const blockedCount = statusRows.length - okCount
  // Two groups, because one grid of five equal cards reads as "do all five".
  // Only the first three belong to the path from nothing to a submission.
  const requiredActions = ACTIONS.filter((action) => action.optional !== true)
  const optionalActions = ACTIONS.filter((action) => action.optional === true)

  return (
    <div data-ykg-root className="text-label">
      <div className="px-4 pt-4 pb-4">
        <PanelHeader
          ready={ready}
          probing={status === undefined && error === ''}
          busy={busy !== ''}
          refreshing={refreshing}
          measured={status !== undefined}
          okCount={okCount}
          blockedCount={blockedCount}
          onRefresh={() => void refreshStatus(true)}
        />
      </div>

      <div data-ykg-tabs role="tablist" aria-label="面板页面" className="flex flex-wrap border-b border-line px-4">
        {TAB_ITEMS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            data-ykg-tab
            aria-selected={activeTab === tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={'px-3 py-2 text-sm ' + (activeTab === tab.key ? 'text-label' : 'text-muted')}
          >
            {tab.title}
          </button>
        ))}
      </div>
      {running && (
        <div className="h-0.5 w-full overflow-hidden bg-layer-2" role="progressbar" aria-label="任务进行中">
          <div data-ykg-progress className="h-full w-1/3 rounded-full bg-[var(--dsw-alias-button-primary-fill)]" />
        </div>
      )}

      <div className="flex flex-col gap-3 px-3 pb-3" data-ykg-sections>
        {activeTab === 'start' && (
        <section className="px-4 py-4">
          <SectionTitle
            title="开始"
            note={running ? '有任务在跑，先等它结束或者取消' : '从零到一次提交，按这个顺序点'}
          />
          <div data-ykg-actions className="flex flex-col gap-2">
            {requiredActions.map((action) => (
              <ActionCard
                key={action.kind}
                action={action}
                busy={busy === action.kind}
                // 任务运行时**所有**卡片都禁用，包括正在跑的那张：它过去只标
                // aria-busy 但仍是可点的（disabled 只挡了别的卡），于是双击
                // 「初始化」会再起一个 setup —— 两个 pip 同时在同一个 venv 里写。
                disabled={busy !== ''}
                onClick={() => void runJob(action.kind, action.path, action.body)}
              />
            ))}
          </div>
          {optionalActions.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-xs text-muted">可选组件 · 不装也能跑完整条流水线</div>
              <div data-ykg-optional className="flex flex-col gap-2">
                {optionalActions.map((action) => (
                  <ActionCard
                    key={action.kind}
                    action={action}
                    busy={busy === action.kind}
                    disabled={busy !== ''}
                    onClick={() => void runJob(action.kind, action.path, action.body)}
                  />
                ))}
              </div>
            </div>
          )}
          {running && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button label="取消任务" variant="ghost" small glyph="stop" busy={false} onClick={() => void cancel()} />
              <span className="text-muted text-xs min-w-0">
                取消只停调度；已经在跑的子进程会走完当前这一步。
              </span>
            </div>
          )}
        </section>
        )}

        {activeTab === 'status' && (
        <section className="px-4 py-4">
          <SectionTitle
            title="状态"
            note={
              status === undefined
                ? '还没探测过'
                : blockedCount === 0
                  ? '全部就绪'
                  : '有 ' + blockedCount + ' 项要处理'
            }
          />
          {statusRows.length === 0 ? (
            <EmptyState
              title="还没体检过"
              body="点右上角「刷新」，或者先跑一次「体检」，这里会列出依赖、凭据、模型通道与隔离层的实际情况。"
            />
          ) : (
            <div className="divide-y divide-line">
              {sortedStatusRows(statusRows).map((item) => (
                <StatusRow key={item.id} item={item} />
              ))}
            </div>
          )}
          {status && (
            <dl data-ykg-paths className="grid grid-cols-1 gap-1 mt-3 text-sm @[30rem]:grid-cols-[auto_1fr] @[30rem]:gap-x-3">
              <dt className="text-muted">工作目录</dt>
              <dd className="text-label break-all">{status.paths.workRoot}</dd>
              <dt className="text-muted">引擎环境</dt>
              <dd className="text-label break-all">{status.paths.venvDir}</dd>
              <dt className="text-muted">跟随模型</dt>
              <dd className="text-label break-all" data-ykg-follow-model>
                {hostModel
                  ? hostModel.model + (hostModel.reasoningEffort ? ' · ' + hostModel.reasoningEffort : '')
                  : '输入框未选择模型，引擎用通道默认'}
              </dd>
            </dl>
          )}
        </section>
        )}

        {activeTab === 'board' && (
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
              className={INPUT_CLASS + ' min-w-0 flex-1 basis-40 mt-0'}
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
                  data-ykg-board-row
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
        )}

        {/* ── 引擎会话观测：Kaggle CLI 跑模型时的会话原文与节点时间线 ── */}
        {activeTab === 'observe' && (
        <section className="px-4 py-4">
          <SectionTitle title="会话观测" note="引擎调用模型的实时记录，只读" />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={obsSlug}
              onChange={(event) => setObsSlug(event.target.value)}
              aria-label="观测比赛"
              className={INPUT_CLASS + ' min-w-0 flex-1 basis-40 mt-0'}
            >
              {obsSlugs.length === 0 && <option value="">（没有可观测的比赛）</option>}
              {obsSlugs.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <button
              type="button"
              data-ykg-quiet="true"
              onClick={() => void fetchObsSlugs()}
              className="rounded-md border border-line px-2.5 py-1.5 text-sm text-label hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              刷新
            </button>
            <button
              type="button"
              data-ykg-quiet={!obsFollowing}
              aria-pressed={obsFollowing}
              onClick={() => setObsFollowing((v) => !v)}
              className={'rounded-md border px-2.5 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
                (obsFollowing ? 'border-transparent bg-[var(--dsw-alias-button-primary-fill)] text-[var(--dsw-alias-label-primary-foreground)]' : 'border-line text-label hover:bg-hover')}
            >
              {obsFollowing ? '跟随中' : '已暂停'}
            </button>
          </div>
          {obsError !== '' && <p className="text-danger text-sm mt-2 break-words">{obsError}</p>}
          {obs && (
            <>
              <p className="text-label text-sm mt-3 font-medium">{obs.headline}</p>
              {obs.nodeRows.length > 0 && (
                <div className="mt-2 divide-y divide-line border-t border-line" data-ykg-obs-nodes>
                  {obs.nodeRows.map((row) => (
                    <div key={row.key} className="grid grid-cols-1 gap-y-0.5 py-1.5 text-sm @[24rem]:grid-cols-[1fr_auto] @[24rem]:gap-x-3">
                      <span className="text-muted break-words">{row.label}</span>
                      <span className="text-label tabular-nums @[24rem]:text-right">{row.value}</span>
                    </div>
                  ))}
                </div>
              )}
              {obs.eventRows.length > 0 && (
                <div className="mt-3 divide-y divide-line border-t border-line" data-ykg-obs-events>
                  {obs.eventRows.map((row) => (
                    <details key={row.key} className="py-2 text-sm">
                      <summary className="cursor-pointer text-label">
                        <span className="shrink-0 text-muted" data-ykg-glyph={row.failed ? 'warn' : 'ok'} aria-hidden="true" />
                        <span className={row.failed ? 'text-danger' : ''}>{row.title}</span>
                        <span className="text-muted ml-2">{row.meta}</span>
                      </summary>
                      <div className="mt-2 space-y-2">
                        <div>
                          <div className="text-muted text-xs mb-1">发给模型</div>
                          <div className="whitespace-pre-wrap break-words text-xs bg-page rounded p-2 max-h-40 overflow-auto">{row.prompt || '（空）'}</div>
                        </div>
                        <div>
                          <div className="text-muted text-xs mb-1">模型输出</div>
                          <div className="whitespace-pre-wrap break-words text-xs bg-page rounded p-2 max-h-60 overflow-auto">{row.response || (row.failed ? '（调用失败）' : '（空）')}</div>
                        </div>
                      </div>
                    </details>
                  ))}
                </div>
              )}
              {obs.errors.length > 0 && (
                <p className="text-warn text-xs mt-2">{obs.errors.join('；')}</p>
              )}
            </>
          )}
        </section>
        )}

        {activeTab === 'config' && (
        <section className="px-4 py-4">
          <SectionTitle
            title="配置"
            note={!writable ? '当前设置只读' : pending.length === 0 ? '改动会立刻用于下一次调用' : pending.length + ' 项待保存'}
          />
          <div>
            {GROUPS.map((group) => (
              <FieldGroup
                key={group.id}
                title={group.title}
                note={group.note}
                glyph={group.glyph}
                open={group.open}
                touched={touched}
                onTouch={(key) => setTouched((previous) => ({ ...previous, [key]: true }))}
                fields={FIELD_ORDER.filter((field) => field.group === group.id)}
                changed={pending.filter((key) => FIELD_ORDER.find((field) => field.key === key)?.group === group.id).length}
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
        )}

        {/*
          不再因为 error 而出现：失败提示已经渲染在动作区（role="alert"），
          这里只会多一个空的「（没有输出）」框 —— 一次失败，两处噪音。
        */}
        {activeTab === 'log' && (
          <section className="px-4 py-4">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <span className="text-sm text-label font-medium">日志</span>
              {/*
              宽度必须显式给：空 span 在 inline 布局里是 0×0，
              动画再怎么脉动也是一颗看不见的点。
            */}
            {busy !== '' && <span data-ykg-live className="shrink-0 w-1.5 h-1.5 rounded-full bg-[var(--dsw-alias-button-primary-fill)]" aria-hidden="true" />}
              {/*
                Only the live state lives here. The outcome sentence (已保存 /
                任务完成 / 任务未通过) is rendered once, outside the tabs, so a
                reader on another tab sees it too — keeping a copy here would
                announce the same words twice.
              */}
              {busy !== '' && (
                <span role="status" className="text-muted text-xs min-w-0" aria-live="polite">运行中</span>
              )}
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

            {/*
              tabIndex: a scroll container that cannot take focus is a scroll
              container a keyboard user cannot scroll (WCAG 2.1.1). The ring is
              what tells them where the keys are about to go.
            */}
            <pre
              ref={logRef}
              data-ykg-log
              tabIndex={0}
              aria-label="任务日志"
              className="px-1 py-2 text-xs font-mono leading-relaxed text-label max-h-64 overflow-auto whitespace-pre-wrap break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent @[40rem]:max-h-80"
            >
              {log.length === 0 ? (busy !== '' ? '（等待输出…）' : '（没有输出）') : log.join('\n')}
            </pre>
          </section>
        )}
      </div>

      {/*
        失败与成功的结论放在**最后一个页签之外**。
        这里曾经只在「开始」页渲染 role="alert"：于是在「配置」页点保存、
        或任务在「日志」页轮询失败时，屏幕上什么都没有——横幅挂在读者并不
        在的那一页上，保存条只是不再变化，看起来就是「点了没反应」。
        同理 notice（已保存 / 任务完成 / 任务未通过）原来只渲染在日志页，
        而那三件事恰恰发生在开始页和配置页。
        仍然只有一处 role="alert" 与一处 aria-live 结论行：同一句话两处渲染
        会被读屏念两遍。
      */}
      {(error !== '' || notice !== '') && (
        <div className="px-3 pb-3" data-ykg-feedback>
          {error !== '' && (
            <div role="alert"
              tabIndex={0}
              aria-label="操作失败原因"
              ref={errorRef}
              className="mt-1 flex items-start gap-2 rounded-md border border-line-2 px-2.5 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="shrink-0 mt-0.5 text-danger" data-ykg-glyph="warn" aria-hidden="true" />
              <span className="text-danger text-sm break-words min-w-0">{error}</span>
            </div>
          )}
          {error === '' && notice !== '' && (
            <p role="status" aria-live="polite" className="mt-1 text-sm text-label break-words">{notice}</p>
          )}
        </div>
      )}

      {/*
        按 pending 而不是 dirty 决定是否出现：dirty 只说明"用户动过草稿"，
        改回原值后它仍是 true，于是底部一直挂着一条「没有实际改动」的栏。
      */}
      {pending.length > 0 && (
        <div
          data-ykg-save
          className="sticky bottom-0 z-10 flex items-center gap-3 border-t border-line-2 bg-layer-2 px-4 py-2.5 rounded-b-lg"
        >
          <div className="min-w-0 flex-1">
            <div className="text-label text-sm">{pending.length} 项未保存</div>
            <div className="text-muted text-xs truncate" title={pendingNames.join('、')}>
              {pendingNames.slice(0, 3).join('、')}
              {pending.length > 3 ? ' 等 ' + pending.length + ' 项' : ''}
            </div>
          </div>
          <div className="ml-auto flex items-center gap-1 shrink-0">
            <Button label="还原" variant="ghost" small busy={false} onClick={revert} />
            <Button
              label="保存"
              variant="primary"
              small
              busy={saving}
              disabled={!writable || saving || pending.length === 0}
              onClick={() => void save()}
            />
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
  measured: boolean
  okCount: number
  blockedCount: number
  onRefresh: () => void
}): React.ReactElement {
  // 「探测中」过去借 missing 这一档，于是打开面板的第一眼是一个红色告警图标
  // —— 正在做的事被画成了"这里有问题"。探测中用旋转图标 + 中性色。
  //
  // 「就绪」也只说 ready（venv + 依赖 + CLI），而 Kaggle 凭据与 LLM 通道不在
  // ready 的判据里：只看 ready 会出现头部「就绪」、下面「1 项待处理」的自相矛盾。
  // 所以只要有非 ok 的行，头部就降一档说「部分就绪」。
  const probing = props.probing
  const partial = !probing && props.measured && props.blockedCount > 0
  const tone: StatusItem['level'] = probing || partial || !props.ready ? 'warn' : 'ok'
  const glyph: GlyphName = probing ? 'spin' : LEVEL_GLYPH[tone]
  const toneClass = probing ? 'text-muted' : LEVEL_TONE[tone]
  const label = probing ? '探测中' : props.ready ? (partial ? '部分就绪' : '就绪') : props.measured ? '待补齐' : '未探测'
  return (
    <div className="flex items-start gap-3">
      <span
        className="shrink-0 w-7 h-7 mt-0.5 text-label"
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
          <span data-ykg-build className="text-muted text-xs tabular-nums">v0.3.1</span>
          <span className="inline-flex items-center gap-1 rounded-full border border-line-2 px-1.5">
            <span className={toneClass} data-ykg-glyph={glyph} aria-hidden="true" />
            <span className="text-muted text-xs">{label}</span>
          </span>
        </div>
        <p className="text-muted text-sm mt-0.5">
          下载数据、切分验证集、跑基线、LLM 迭代特征、融合、校验、提交、读回榜分，全流程交给 AI。
        </p>
        {props.measured && (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="inline-flex items-center gap-1 text-muted">
              <span className="text-label tabular-nums">{props.okCount}</span> 项就绪
            </span>
            <span className="inline-flex items-center gap-1 text-muted">
              <span className={props.blockedCount === 0 ? 'text-label tabular-nums' : 'text-warn tabular-nums'}>
                {props.blockedCount}
              </span>
              项待处理
            </span>
          </div>
        )}
      </div>
      {/* disabled 带上 refreshing：refreshStatus 没有 in-flight 守卫，连点会发
          出多个并发请求，先回来的那个还会把 refreshing 提前置回 false。 */}
      <Button
        label="刷新"
        variant="ghost"
        small
        glyph="pulse"
        busy={props.refreshing}
        disabled={props.busy || props.refreshing}
        onClick={props.onRefresh}
      />
    </div>
  )
}

function SectionTitle({ title, note }: { title: string; note: string }): React.ReactElement {
  return (
    <div data-ykg-section-title className="flex items-baseline gap-2 mb-2 flex-wrap">
      <div className="text-sm text-label font-medium">{title}</div>
      {note !== '' && <div className="text-muted text-xs min-w-0">{note}</div>}
    </div>
  )
}

/**
 * One action, as a card.
 *
 * The whole card is the button: a hint paragraph that sits outside the hit
 * area is a hint the reader has to aim next to. It is a real <button> with
 * two lines of text, so keyboard and screen-reader users get the label and the
 * explanation together instead of a bare verb.
 */
function ActionCard(props: {
  action: (typeof ACTIONS)[number]
  busy: boolean
  disabled: boolean
  onClick: () => void
}): React.ReactElement {
  const primary = props.action.primary === true
  return (
    <button
      type="button"
      data-ykg-card
      onClick={props.onClick}
      disabled={props.disabled}
      aria-busy={props.busy}
      className={
        'group flex min-w-0 items-start gap-2 px-1 py-2 text-left transition-colors duration-150 ' +
        'hover:bg-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'
      }
    >
      <span
        className={(primary ? 'text-label ' : 'text-muted ') + 'shrink-0 mt-0.5 w-4 h-4'}
        data-ykg-glyph={props.busy ? 'spin' : props.action.glyph}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-label">
          {props.action.label}
          {props.action.optional === true ? <span className="ml-1.5 text-xs text-muted">可选</span> : null}
        </span>
        <span className="mt-0.5 block text-xs text-muted break-words">{props.action.hint}</span>
      </span>
    </button>
  )
}

/** What a section says before it has anything to say. */
function EmptyState(props: { title: string; body: string }): React.ReactElement {
  return (
    <div className="px-1 py-2">
      <div className="text-sm text-label">{props.title}</div>
      <p className="mt-1 text-xs text-muted break-words">{props.body}</p>
    </div>
  )
}

/**
 * Broken first, then missing, then fine.
 *
 * A status list sorted by how the host happens to assemble it puts two green
 * rows above the one red row the reader opened the panel to see.
 */
const LEVEL_ORDER: Record<StatusItem['level'], number> = { missing: 0, warn: 1, ok: 2 }

function sortedStatusRows(items: StatusItem[]): StatusItem[] {
  return [...items].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
}

function StatusRow({ item }: { item: StatusItem }): React.ReactElement {
  // What was measured, then what to do about it — one grey is how a fix line
  // turns into noise the reader skips next to the fact it belongs to.
  const fixable = item.level !== 'ok' && item.fix !== undefined && item.fix !== ''
  return (
    <div data-ykg-status-row className="grid grid-cols-[16px_1fr] gap-x-3 gap-y-0.5 py-2 @[30rem]:grid-cols-[16px_minmax(6rem,8rem)_1fr]">
      <span className={LEVEL_TONE[item.level]} data-ykg-glyph={LEVEL_GLYPH[item.level]} aria-hidden="true" />
      <span className="text-label text-sm break-words">{item.label}</span>
      <span className="min-w-0 text-sm break-words @[30rem]:col-start-3">
        <span className={item.level === 'ok' ? 'text-muted' : 'text-label'}>{item.detail ?? ''}</span>
        {fixable ? <span className="text-muted"> · {item.fix}</span> : null}
      </span>
    </div>
  )
}

function FieldGroup(props: {
  title: string
  note: string
  glyph: GlyphName
  open: boolean
  touched: Record<string, boolean>
  onTouch: (key: keyof Settings) => void
  fields: typeof FIELD_ORDER
  changed: number
  draft: Draft
  disabled: boolean
  onChange: (key: keyof Settings, value: string | boolean | number) => void
}): React.ReactElement {
  const groupRef = React.useRef<HTMLDetailsElement | null>(null)
  // 只应用初始展开状态：props.open 是固定值，之后由用户自己决定开合。
  React.useEffect(() => {
    const node = groupRef.current
    if (node) node.open = props.open
  }, [])
  return (
    // 不用 `open={props.open}`：那是受控属性，每次重渲染都会被写回，
    // 于是「展开一个默认收起的组 → 在字段里打字 → setDraft 触发重渲染」
    // 会让组当场收起，正在编辑的输入框从屏幕上消失。React 也没有
    // details 的 defaultOpen，所以在挂载时直接写这一次 DOM。
    <details ref={groupRef} data-ykg-group className="group border-t border-line first:border-t-0">
      <summary className="flex items-center gap-2 py-2 px-1 -mx-1 rounded-md hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        <span data-ykg-chevron className="shrink-0 text-muted" data-ykg-glyph="arrow" aria-hidden="true" />
        <span className="shrink-0 text-muted" data-ykg-glyph={props.glyph} aria-hidden="true" />
        <span className="shrink-0 text-sm text-label font-medium">{props.title}</span>
        {props.changed > 0 && (
          <span className="shrink-0 rounded-full border border-line-2 px-1.5 text-xs text-label tabular-nums">
            {'改 ' + props.changed}
          </span>
        )}
      </summary>
      {/*
        分组说明不再挤在 summary 右侧那截被 truncate 的宽度里。收起时它只剩
        半句（"改动会立刻用于下…"），而这类说明恰恰是"改了之后会发生什么"，
        半句比没有更容易读错。展开后在字段上方完整给一行。
      */}
      <div data-ykg-group-body>
        <p className="mb-2 text-xs text-muted break-words">{props.note}</p>
        <div data-ykg-field-list className="flex flex-col gap-3 pb-3 pt-1">
          {props.fields.map((field) => (
            <Field
              key={field.key}
              label={field.label}
              hint={field.hint}
              kind={field.kind}
              value={props.draft[field.key] ?? (field.kind === 'bool' ? false : '')}
              disabled={props.disabled}
              touched={props.touched[field.key] === true}
              onTouch={() => props.onTouch(field.key)}
              error={props.touched[field.key] === true ? validateFieldValue(field.key, props.draft[field.key]) : undefined}
              onChange={(value) => props.onChange(field.key, value)}
            />
          ))}
        </div>
      </div>
    </details>
  )
}

const INPUT_CLASS =
  'bg-page border border-line rounded-md px-2.5 py-1.5 text-sm text-label w-full disabled:opacity-60 ' +
  'hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
  'focus-visible:border-accent transition-colors'

function Field(props: {
  label: string
  hint: string
  kind: FieldKind
  value: string | boolean | number
  disabled: boolean
  touched: boolean
  onTouch: () => void
  error?: string
  onChange: (value: string | boolean | number) => void
}): React.ReactElement {
  const id = React.useId()
  const [revealed, setRevealed] = React.useState(false)
  const errorId = id + '-error'
  const invalid = props.error !== undefined

  if (props.kind === 'bool') {
    return (
      <div data-ykg-field className="min-w-0">
        <div data-ykg-field-main>
          <label htmlFor={id} className="block text-sm text-label">
            {props.label}
          </label>
          <p className="text-muted text-xs mt-0.5 break-words">{props.hint}</p>
        </div>
        <div data-ykg-field-control className="flex justify-end">
          <Switch id={id} on={props.value === true} disabled={props.disabled} onChange={props.onChange} />
        </div>
      </div>
    )
  }

  return (
    <div data-ykg-field className="min-w-0">
      <div data-ykg-field-main>
        <label htmlFor={id} className="block text-sm text-label">
          {props.label}
        </label>
        <p className="text-muted text-xs mt-0.5 break-words">{props.hint}</p>
        <p
          data-ykg-field-error
          id={errorId}
          className={'min-h-4 mt-0.5 text-xs text-danger break-words ' + (invalid ? '' : 'invisible')}
        >
          {props.error ?? ''}
        </p>
      </div>
      <div data-ykg-field-control className="min-w-0">
      {props.kind === 'select' ? (
        <select
          id={id}
          value={String(props.value ?? '')}
          disabled={props.disabled}
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onBlur={props.onTouch}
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
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            onBlur={props.onTouch}
            onChange={(event) => props.onChange(event.target.value)}
            className={INPUT_CLASS + ' font-mono'}
          />
          <button
            type="button"
            data-ykg-quiet="true"
            aria-pressed={revealed}
            disabled={props.disabled}
            onClick={() => setRevealed((previous) => !previous)}
            className="shrink-0 rounded-md border border-line px-2 py-1.5 text-xs text-muted hover:bg-hover hover:text-label transition-colors disabled:opacity-50"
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
          aria-invalid={invalid}
          aria-describedby={invalid ? errorId : undefined}
          onBlur={props.onTouch}
          onChange={(event) => {
            // Keep the raw string so a cleared number field stays empty instead
            // of snapping to 0 while the reader is still typing.
            props.onChange(event.target.value)
          }}
          className={INPUT_CLASS + ' mt-1'}
        />
      )}
      </div>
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
  /** Optional leading icon; while busy it is replaced by the spinner. */
  glyph?: GlyphName
}): React.ReactElement {
  const variant = props.variant ?? 'secondary'
  // 24px square is the WCAG 2.5.8 floor for a pointer target and this shell is
  // often used at 125% scaling, so the small variant keeps the same vertical
  // padding as the normal one and only shrinks the type.
  const size = props.small === true ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm'
  const tone =
    variant === 'primary'
      ? 'border border-transparent bg-[var(--dsw-alias-button-primary-fill)] text-[var(--dsw-alias-label-primary-foreground)]'
      : variant === 'ghost'
        ? 'border border-transparent text-muted hover:text-label hover:bg-hover'
        : 'border border-line-2 text-label hover:bg-hover'
  const icon = props.busy ? 'spin' : props.glyph
  return (
    <button
      type="button"
      data-ykg-quiet={variant !== 'primary'}
      onClick={props.onClick}
      disabled={props.disabled === true}
      aria-busy={props.busy}
      className={
        'inline-flex items-center gap-1.5 rounded-md transition-colors duration-150 disabled:opacity-50 ' +
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:translate-y-px ' +
        size + ' ' + tone
      }
    >
      {icon !== undefined && <span className="shrink-0 text-current" data-ykg-glyph={icon} aria-hidden="true" />}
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