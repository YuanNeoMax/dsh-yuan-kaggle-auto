/**
 * tests/panel-contract.test.ts — the settings panel's own invariants.
 *
 * The panel is a single 900-line component with no DOM test environment, so the
 * rules that would otherwise rot silently are checked against the source text:
 * every persisted field is rendered, no colour is a literal, no weight the shell
 * does not have, no emoji. Each of these has broken at least once in this
 * project's history, and each is invisible in a screenshot until it is.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULTS, LLM_PROVIDERS } from '../src/config-core.ts'

const ROOT = join(import.meta.dirname, '..')
const panel = readFileSync(join(ROOT, 'src', 'client', 'index.tsx'), 'utf8')
const icons = readFileSync(join(ROOT, 'src', 'client', 'icons.ts'), 'utf8')

describe('panel: every setting is rendered', () => {
  it('lists one entry per persisted field, with no extras', () => {
    const keys = [...panel.matchAll(/key: '([A-Za-z][A-Za-z0-9]*)', label:/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(0)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.sort()).toEqual(Object.keys(DEFAULTS).sort())
  })

  it('never leaves the reader staring at a spinner that has no reason to stop', () => {
    // probing 的判据是「status === undefined 且没有 error」：一个静默
    // return 的取数分支会让头部永远停在「探测中」。取数失败必须留下痕迹。
    //
    // 2026-11-14 修正：这条原来用固定 1200 字符的窗口切取数函数，窗口会越过
    // 函数边界读进下一个函数 —— load() 自己从不碰 ctx.fetch，它靠的是
    // describe() 的 try/catch，但它那条断言能通过，只因为窗口里恰好有
    // refreshStatus 的 `if (!ctx.fetch)`。改成按函数边界切，并对两个分支都认。
    const bodyOf = (fn: string) => {
      const at = panel.indexOf('const ' + fn + ' = React.useCallback')
      expect(at, 'missing ' + fn).toBeGreaterThan(0)
      // 从当前这个 useCallback 之后找下一个，否则会落在声明行自己身上。
      const afterHead = panel.indexOf('React.useCallback', at) + 1
      const next = panel.indexOf('React.useCallback', afterHead)
      return panel.slice(at, next === -1 ? undefined : next)
    }
    for (const fn of ['load', 'refreshStatus', 'queryLeaderboard']) {
      const body = bodyOf(fn)
      const guarded = body.includes('ctx.fetch') || /catch \(cause\) \{[\s\S]*setError\(/.test(body)
      expect(guarded, fn + ' has neither a fetch guard nor a catch that reports').toBe(true)
    }
    expect(panel).toContain('宿主未提供 fetch')
  })

  it('files every field under a group that exists, and leaves no group empty', () => {
    const groups = [...panel.matchAll(/\{ id: '([a-z]+)', title:/g)].map((m) => m[1])
    const filed = [...panel.matchAll(/kind: '[a-z]+', group: '([a-z]+)'/g)].map((m) => m[1])
    expect(groups.length).toBeGreaterThan(1)
    // 空组会渲染成一个只有标题的 details —— 看着像「这里本该有东西」。
    for (const group of groups) expect(filed, 'empty group: ' + group).toContain(group)
    // 字段指向不存在的组则彻底不渲染，而这个字段的改动会静默丢失。
    for (const group of filed) expect(groups, 'unknown group: ' + group).toContain(group)
  })

  it('offers exactly the providers the config accepts', () => {
    const options = [...panel.matchAll(/value: '(auto|ofm|deepseek|trae|openai|dashscope|siliconflow|openrouter|custom)'/g)]
    // The list is rendered from LLM_PROVIDERS, not spelled out here — the
    // assertion is that the panel imports it instead of duplicating it.
    expect(options.length).toBe(0)
    expect(panel).toContain('LLM_PROVIDERS')
    expect(LLM_PROVIDERS).toContain('auto')
  })
})

describe('panel: visual rules the shell enforces', () => {
  it('uses no literal colour', () => {
    const literals = [...panel.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g)].map((m) => m[0])
    expect(literals).toEqual([])
  })

  it('uses no weight above 500', () => {
    expect(panel).not.toMatch(/font-(semibold|bold|extrabold|black)\b/)
  })

  it('uses no Tailwind palette colour', () => {
    expect(panel).not.toMatch(/\b(?:bg|text|border|ring|divide)-(?:slate|gray|zinc|neutral|stone|red|green|blue|amber|yellow|indigo)-\d{2,3}\b/)
  })

  it('draws no emoji', () => {
    const emoji = [...panel.matchAll(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu)].map((m) => m[0])
    expect(emoji).toEqual([])
  })

  it('gets every glyph from the icon module, and every name is real', () => {
    const declared = [...icons.matchAll(/^  ([a-z]+): GLYPH_/gm)].map((m) => m[1])
    const used = new Set([...panel.matchAll(/data-ykg-glyph="([a-z]+)"/g)].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(0)
    for (const name of used) expect(declared, 'unknown glyph: ' + name).toContain(name)
  })
})

describe('panel: interaction rules', () => {
  it('makes the running job cancellable instead of a dead end', () => {
    expect(panel).toContain('/job/cancel')
    expect(panel).toMatch(/jobRef/)
  })

  it('never builds a URL by string concatenation of user input', () => {
    // The job id comes from the host, and it is encoded exactly once.
    expect(panel).toContain('encodeURIComponent(jobId)')
  })

  it('announces background state without a click', () => {
    expect(panel).toContain('aria-live')
    expect(panel).toContain('role="alert"')
  })

  it('honours reduced motion for everything it animates', () => {
    const animated = [...panel.matchAll(/animation:|transition:/g)]
    expect(animated.length).toBeGreaterThan(0)
    expect(panel).toContain('prefers-reduced-motion')
  })

  it('keeps a switch announceable as a switch', () => {
    expect(panel).toContain('role="switch"')
    expect(panel).toContain('aria-checked')
  })

  it('wraps every collapsible group in a real disclosure, not a div', () => {
    expect(panel).toContain('<details')
    expect(panel).toContain('<summary')
  })

  it('stops polling when the panel unmounts', () => {
    // The loop is 2400 ticks of 500 ms; without the guard a closed dialog keeps
    // asking the host about a job nobody is watching.
    expect(panel).toContain('mountedRef')
    expect(panel).toMatch(/if \(!mountedRef\.current\) return/)
  })

  it('does not offer to save a draft that equals what the host already has', () => {
    // dirty stays true when a field is typed and then typed back; the pending
    // list is what decides, so the button must be disabled at zero.
    expect(panel).toContain('pending.length === 0')
  })
})

describe('panel: nothing a reader has to guess', () => {
  it('gives every action a sentence, not just a verb', () => {
    // Five buttons labelled 初始化环境 / 体检 / 跑通演练 / 安装 ego / skill 桥接 are
    // indistinguishable to a first-time reader without the hint line.
    const actions = panel.slice(panel.indexOf('const ACTIONS'), panel.indexOf('function draftFrom'))
    const kinds = [...actions.matchAll(/kind: '([a-z-]+)'/g)].map((m) => m[1])
    const hints = [...actions.matchAll(/hint: '([^']{8,})'/g)].map((m) => m[1])
    expect(kinds.length).toBeGreaterThan(3)
    expect(hints.length).toBe(kinds.length)
  })

  it('puts the broken rows first instead of wherever the host listed them', () => {
    // A green row above the red one is the row the reader scrolls past.
    expect(panel).toContain('sortedStatusRows')
    expect(panel).toMatch(/missing: 0, warn: 1, ok: 2/)
  })

  it('names the fields it is about to save instead of only counting them', () => {
    expect(panel).toContain('const pendingNames = pending.map(')
    expect(panel).toContain('pendingNames.slice(0, 3)')
    // Truncation without a title hides the very names the bar exists to show.
    expect(panel).toContain('title={pendingNames.join')
  })

  it('keeps every clickable target above the WCAG 2.5.8 floor', () => {
    // py-1 on a 12px line was a 24px-tall button: technically legal, unusable
    // at 125% scaling. Small and normal now share the vertical padding.
    expect(panel).toContain("'px-2.5 py-1.5 text-xs'")
    expect(panel).toContain("'px-3 py-2 text-sm'")
  })
})

describe('panel: the action cards are grouped by whether you need them', () => {
  it('keeps the optional components out of the ladder to a first submission', () => {
    // Five equal cards in one grid read as "do all five". install-ego and
    // install-skill are optional: the pipeline reaches a submission without
    // them, so they get their own heading and a per-card mark.
    expect(panel).toContain('const requiredActions = ACTIONS.filter((action) => action.optional !== true)')
    expect(panel).toContain('const optionalActions = ACTIONS.filter((action) => action.optional === true)')
    expect(panel).toContain('不装也能跑完整条流水线')
    expect(panel).toContain('{props.action.optional === true ?')
  })

  it('marks both companion installs as optional in the data, not only in the layout', () => {
    const block = panel.slice(panel.indexOf('const ACTIONS'), panel.indexOf('function draftFrom'))
    const kinds = [...block.matchAll(/kind: '([a-z-]+)'/g)].length
    const optional = [...block.matchAll(/optional: true,/g)].length
    expect(kinds).toBeGreaterThan(3)
    expect(optional).toBe(2)
    expect(panel).toContain('[data-ykg-optional]')
  })
})

describe('panel: reflow that does not depend on the host', () => {
  it('declares its own query container instead of trusting the shell', () => {
    // The settings dialog is roughly 600px inside a wider window, so a
    // viewport breakpoint measures the wrong box. Declaring the container
    // here makes the reflow work whether or not the host sheet sets one.
    expect(panel).toContain('[data-ykg-root]{container-type:inline-size}')
    expect(panel).toMatch(/<div data-ykg-root/)
  })

  it('mirrors each container query as plain CSS, not only as a utility', () => {
    // The @[30rem]: utilities only exist if the host utility engine ships
    // that variant; the plain rules keep the layout intact either way.
    const hooks = ['data-ykg-actions', 'data-ykg-paths', 'data-ykg-status-row', 'data-ykg-board-row', 'data-ykg-log']
    for (const hook of hooks) {
      expect(panel).toContain(hook)
      expect(panel).toContain('[' + hook + ']{')
    }
    expect(panel).toContain('@container (min-width: 30rem)')
  })
})
describe('panel: every scroll container can be reached from the keyboard', () => {
  it('gives the log pane a tab stop and a name', () => {
    // A div with overflow:auto is scrollable with a wheel and with arrow keys
    // ONLY once it holds focus, and a plain <pre> never takes focus. The name
    // is what a screen reader announces when the tab lands there.
    // Anchored on the element, not on the first mention of the hook: the hook
    // also appears in the stylesheet above the JSX.
    const at = panel.indexOf('<pre')
    expect(at).toBeGreaterThan(-1)
    const block = panel.slice(at, at + 500)
    expect(block).toContain('data-ykg-log')
    expect(block).toContain('tabIndex={0}')
    expect(block).toContain('aria-label=')
    expect(block).toContain('focus-visible:ring-2')
  })
})

describe('panel: the failure message lands where the click was', () => {
  it('renders the error next to the action cards, not only at the bottom', () => {
    // The action cards sit at the top of the page. With the alert only in the
    // log section a failed 「体检」 left the reader looking at the button with no
    // explanation in sight. One alert, in the action section.
    const actionsAt = panel.indexOf('data-ykg-actions')
    const errorAt = panel.indexOf('role="alert"')
    expect(actionsAt).toBeGreaterThan(-1)
    expect(errorAt).toBeGreaterThan(actionsAt)
    // Counted as an element, not as the words: the comment above explains the
    // rule and would otherwise be counted as a second alert.
    expect(panel.split('<div role="alert"').length - 1).toBe(1)
  })

  it('stops pretending an idle panel is waiting for output', () => {
    // 「（等待输出…）」 with nothing running reads as a stuck job.
    expect(panel).toContain("busy !== '' ? '（等待输出…）' : '（没有输出）'")
  })
})

describe('panel: a group the reader opened stays open', () => {
  it('applies the default open state once instead of controlling it on every render', () => {
    // `open={...}` is controlled: every setDraft re-render wrote it back, so
    // typing in a field inside a default-closed group collapsed the group and
    // took the input off the screen mid-edit.
    const group = panel.slice(panel.indexOf('function FieldGroup'), panel.indexOf('const INPUT_CLASS'))
    // 检查的是 JSX 属性本身，不是注释里那句「不用 open={props.open}」。
    expect(group).not.toMatch(/<details[^>]*\bopen=/)
    // React 没有 details 的 defaultOpen，所以初始值靠 ref 在挂载时写一次。
    expect(group).toContain('groupRef.current')
    expect(group).toContain('node.open = props.open')
  })
})

describe('panel: a group explains itself where there is room for the sentence', () => {
  it('does not clip the group note into the collapsed summary row', () => {
    // The note used to sit right-aligned in <summary> with truncate, so a narrow
    // panel showed「改动会立刻用于下…」— half a sentence about consequences.
    expect(panel).not.toContain('title={props.note}')
    expect(panel).toContain('<p className="mb-2 text-xs text-muted break-words">{props.note}</p>')
  })
})

describe('panel: a state the reader cannot act on does not stay on screen', () => {
  it('hides the save bar when the draft matches what the host already has', () => {
    // dirty means "the user touched something"; after they undo it the draft is
    // identical to the host's values but dirty is still true, so the bar stayed
    // up saying「没有实际改动」— a toolbar for nothing.
    expect(panel).toContain('{pending.length > 0 && (')
    expect(panel).not.toContain("'没有实际改动'")
  })

  it('does not open an empty log box just to repeat an error shown above', () => {
    // The error already renders next to the cards; the log section used to appear
    // too, showing「（没有输出）」under it.
    expect(panel).toContain("{(log.length > 0 || busy !== '' || notice !== '') && (")
  })
})

describe('panel: the header tells the truth about what it knows', () => {
  it('never paints the loading state as an error', () => {
    // 'probing' used to borrow the 'missing' level, so the first frame after
    // opening the panel was a red warning icon for something that was working.
    expect(panel).toContain("probing ? 'spin' : LEVEL_GLYPH[tone]")
    expect(panel).not.toContain("tone: StatusItem['level'] = props.probing ? 'missing'")
  })

  it('does not say 就绪 while the list it just rendered has open items', () => {
    // ready covers venv/deps/CLI only; credentials and the LLM channel are not in
    // it, so '就绪' next to '1 项待处理' was two answers to the same question.
    expect(panel).toContain("partial ? '部分就绪' : '就绪'")
    expect(panel).toContain('props.blockedCount > 0')
  })
})

describe('panel: one job at a time', () => {
  it('does not let the refresh button fire a second request while the first is open', () => {
    // refreshStatus has no in-flight guard: a double click sent two /status
    // requests and the earlier reply cleared the spinner for the later one.
    const header = panel.slice(panel.indexOf('function PanelHeader'), panel.indexOf('function SectionTitle'))
    expect(header).toContain('busy={props.refreshing}')
    expect(header).toContain('disabled={props.busy || props.refreshing}')
  })
  it('disables every action card while a job is running, including the running one', () => {
    // The running card used to stay clickable (only its siblings were disabled),
    // so double-clicking 「初始化」 started a second setup against the same venv.
    expect(panel).not.toContain("disabled={busy !== '' && busy !== action.kind}")
    const calls = panel.split('disabled={busy !== \'\'}').length - 1
    expect(calls).toBeGreaterThanOrEqual(2)
  })
})
describe('panel: motion is state, and it leaves when the state does', () => {
  it('only moves what the reader just caused', () => {
    const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))
    // Three entering animations, each tied to something the reader did:
    // opening a group, a job starting, the save bar appearing.
    expect(css).toContain('@keyframes ykg-reveal')
    expect(css).toContain('@keyframes ykg-save-in')
    expect(css).toContain('[data-ykg-group][open] > [data-ykg-group-body]{animation:ykg-reveal')
    expect(css).toContain('[data-ykg-save]{animation:ykg-save-in')
    // A card that lifts on hover must not lift when it cannot be pressed.
    expect(css).toContain('[data-ykg-card]:not(:disabled):hover')
    expect(panel).toContain('data-ykg-card')
    expect(panel).toContain('data-ykg-group-body')
  })

  it('turns every one of them off when the reader asked for less motion', () => {
    const css = panel.slice(panel.indexOf('const panelCss'), panel.indexOf('function Section'))
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const rule of ['data-ykg-card', 'data-ykg-save', 'data-ykg-group-body', 'data-ykg-progress', 'data-ykg-live']) {
      expect(reduced).toContain('[' + rule + ']')
    }
  })

  it('gives the running dot a size, because an empty span is 0x0', () => {
    const dot = panel.slice(panel.indexOf('data-ykg-live className='))
    const tag = dot.slice(0, dot.indexOf('/>'))
    expect(tag).toMatch(/\bw-1\.5\b/)
    expect(tag).toMatch(/\bh-1\.5\b/)
  })
})
describe('panel: a poll that gave up says so', () => {
  it('does not fall out of the loop without a word', () => {
    // 2400 ticks is 20 minutes. Leaving the loop silently cleared the spinner
    // and stopped the log, so the reader saw "nothing is happening" while the
    // job kept running on the host.
    expect(panel).toContain('let settled = false')
    expect(panel).toContain('if (!settled && mountedRef.current)')
    expect(panel).toContain('20 分钟仍未结束')
  })

  it('explains a cancel that could not be sent instead of doing nothing', () => {
    const cancel = panel.slice(panel.indexOf('const cancel = React.useCallback'), panel.indexOf('const runJob = React.useCallback'))
    expect(cancel).toContain('任务 id 还没拿到')
    expect(cancel).toContain('宿主未提供 fetch，无法取消')
  })
})

describe('panel: the failure message can be reached from the keyboard', () => {
  // design_review (uiuxskill, Focusable Error Summary, High): "Place it at the
  // top of the form; move focus to its heading or container after failed
  // submit". The alert already sits beside the cards that caused it, but a
  // plain <div role="alert"> is announced once and then unreachable: a keyboard
  // reader cannot tab to the sentence, read it at their own pace, or discover
  // where it went. role="alert" is an announcement, not a focus target.
  it('gives the one alert a tab stop and an accessible name', () => {
    const at = panel.indexOf('<div role="alert"')
    expect(at).toBeGreaterThan(-1)
    const tag = panel.slice(at, panel.indexOf('>', at) + 1)
    expect(tag).toContain('tabIndex={0}')
    expect(tag).toContain('aria-label=')
    expect(tag).toContain('ref=')
    expect(tag).toContain('focus-visible:ring-2')
  })

  it('moves focus to the alert when a new error appears', () => {
    // Anchored on the effect, not on any occurrence of the word "focus":
    // the stylesheet has focus-visible rules and the log effect has its own.
    expect(panel).toContain('errorRef.current?.focus()')
    const effect = panel.match(/React\.useEffect\(\(\) => \{[\s\S]*?errorRef\.current\?\.focus\(\)[\s\S]*?\}, \[error\]\)/)
    expect(effect, 'no effect focuses the alert keyed on error').not.toBeNull()
    expect(effect?.[0]).toContain("if (error === '') return")
  })
})

describe('panel: the first screen does not wait for one request before starting the next', () => {
  // design_review (Defer Await / Parallel Fetching): load() and
  // refreshStatus() are independent. Awaiting one before the other doubles
  // the first-paint latency and, worse, a rejected describe() would skip the
  // status probe entirely — the header would spin with no explanation.
  it('starts both fetches in the same effect without a sequential await', () => {
    const effect = panel.match(/React\.useEffect\(\(\) => \{[\s\S]*?\}, \[load, refreshStatus\]\)/)
    expect(effect, 'mount effect missing').not.toBeNull()
    const body = effect?.[0] ?? ''
    expect(body).toContain('void load()')
    expect(body).toContain('void refreshStatus()')
    expect(body).not.toMatch(/await load\(\)/)
    expect(body).not.toMatch(/await refreshStatus\(\)/)
  })
})

describe('panel: a host RPC that rejects is reported, not swallowed', () => {
  // describe() / mutate() 是宿主 RPC：失败时可能 reject 而不是回 {ok:false}。
  // 一个没有 catch 的 await 会变成未处理的 rejection —— 面板停在默认值上，
  // 屏幕上没有原因，而「保存」还在把默认值当用户配置写回去。
  const between = (start: string, end: string) => {
    const from = panel.indexOf(start)
    const to = panel.indexOf(end, from + 1)
    return from === -1 || to === -1 ? '' : panel.slice(from, to)
  }

  it('catches a rejected describe() and says what happened', () => {
    const body = between('const load = React.useCallback', 'const refreshStatus = React.useCallback')
    expect(body).toContain('try {')
    expect(body).toMatch(/catch \(cause\) \{[\s\S]*setError\(/)
  })

  it('catches a rejected mutate() so a failed save does not look like a no-op', () => {
    const body = between('const save = React.useCallback', 'const revert = React.useCallback')
    expect(body).toContain('try {')
    expect(body).toMatch(/catch \(cause\) \{[\s\S]*setError\(/)
  })
})

