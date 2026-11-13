import { afterAll, describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runStreaming } from '../src/python.ts'
import { quoteForCmd } from '../src/python.ts'

/**
 * `shell: true` 的双刃：它让 `.cmd` shim 可执行，但也让 **cmd.exe 重新解析
 * 每个参数**。
 *
 * ## 上一轮修了什么、这一轮又补了什么
 *
 * 上一轮发现 `spawn('pnpm.cmd')` 在 Windows 上抛 `EINVAL`，加 `shell: true`
 * 修好 —— 否则一键装 ego 在 Windows 上 100% 失败。
 *
 * 但 `shell: true` 引入了新的静默错误：cmd 把 `^` 当转义符、`>` 当重定向。
 * 实测（`cmd /c echo <arg>`）：
 *
 *     dsh-ego-browser@^0.9  →  dsh-ego-browser@0.9   （^ 被吃掉）
 *     pkg@>=1.0.0           →  （空）                 （> 当成重定向）
 *
 * 而本插件默认 `egoVersion` **就是** `^0.9` —— 不引号就会装错版本**还报成功**。
 * 这比"装不上"更糟：用户会得到一个他不知道是错的版本。
 *
 * 这两条合起来说明一件事：修一个平台的兼容问题，可能给同一平台的另一处
 * 引入静默错误。所以引号这一步必须有自己的测试。
 */

describe('quoteForCmd', () => {
  it('leaves a plain token untouched', () => {
    // 常见参数不该被加引号，否则 pnpm 会收到字面引号。
    expect(quoteForCmd('--save-exact')).toBe('--save-exact')
    expect(quoteForCmd('dsh-ego-browser')).toBe('dsh-ego-browser')
    expect(quoteForCmd('1.2.3')).toBe('1.2.3')
  })

  it('quotes a semver caret range', () => {
    // 这是默认 egoVersion，也是最容易被吃掉的一个。
    const quoted = quoteForCmd('dsh-ego-browser@^0.9')
    expect(quoted).toBe('"dsh-ego-browser@^0.9"')
    expect(quoted).toContain('^')
  })

  it('quotes comparator ranges', () => {
    // `>` 在 cmd 里是重定向；不加引号整段参数会消失。
    // 这不是理论：跑这组测试时它在仓库根目录真的生成了一个名为 `1.0.0`
    // 的文件，内容是 `pkg@` —— cmd 把 `>=1.0.0` 当成了重定向目标。
    // 那条命令之所以能生成文件，正说明不加引号时参数确实被 cmd 接管了。
    expect(quoteForCmd('pkg@>=1.0.0')).toBe('"pkg@>=1.0.0"')
    expect(quoteForCmd('pkg@<=2.0.0')).toBe('"pkg@<=2.0.0"')
  })

  it('quotes every cmd metacharacter', () => {
    for (const meta of ['^', '&', '|', '<', '>', '(', ')']) {
      const arg = `a${meta}b`
      expect(quoteForCmd(arg), `not quoted: ${arg}`).toBe(`"${arg}"`)
    }
  })

  it('quotes anything with whitespace', () => {
    expect(quoteForCmd('a b')).toBe('"a b"')
    expect(quoteForCmd(' C:\\Program Files\\x ')).toBe('" C:\\Program Files\\x "')
  })

  it('escapes embedded double quotes', () => {
    expect(quoteForCmd('say "hi"')).toBe('"say \\"hi\\""')
  })

  it('keeps an empty argument from collapsing', () => {
    // 空参数不加引号会被 cmd 吃掉，导致 --message "" 变成下一个 flag 的值。
    expect(quoteForCmd('')).toBe('""')
  })

  it('quotes a Windows path with spaces', () => {
    expect(quoteForCmd('C:\\Users\\me\\my pkg\\dsh-ego-browser-0.9.7.tgz')).toBe(
      '"C:\\Users\\me\\my pkg\\dsh-ego-browser-0.9.7.tgz"',
    )
  })
})

/**
 * 端到端：真的 spawn 一个 `.cmd`，验证 shell 路径可用。
 *
 * 只在 Windows 且 pnpm 在场时运行 —— 这是唯一能证明"上一轮的 EINVAL 修复
 * 真的生效"的方式。跳过而不是失败：没有 pnpm 的开发机是正常状态。
 */
const hasPnpm = (() => {
  try {
    // 只是探测存在性，不执行。
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pnpm'], { encoding: 'utf8' })
    return r.status === 0
  } catch {
    return false
  }
})()

describe.skipIf(process.platform !== 'win32' || !hasPnpm)('runStreaming with a .cmd shim', () => {
  it('spawns pnpm.cmd successfully (the EINVAL regression)', async () => {
    const result = await runStreaming('pnpm.cmd', ['--version'], { timeoutMs: 60_000 })
    // Before the `shell: true` fix this threw EINVAL and never produced a code.
    expect(result.code).toBe(0)
    expect(result.output.trim()).toMatch(/\d+\.\d+/)
  }, 90_000)

})

/**
 * 一个真实存在的 .cmd 夹具：把收到的第一个参数原样回显。
 *
 * 用它的理由：`runStreaming` 的引号只在 `.cmd`/`.bat` 分支生效，而
 * 拿一个不存在的 .cmd 去跑，唯一能断言的就只剩「code 是数字」—— 恒真。
 */
function shellProbe(ext: '.cmd' | '.bat'): string {
  const dir = mkdtempSync(join(tmpdir(), 'ykg-shell-'))
  const file = join(dir, 'echo-args' + ext)
  writeFileSync(file, '@echo off\r\necho %1\r\n', 'utf8')
  probes.push(() => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } })
  return file
}

const probes: Array<() => void> = []

afterAll(() => { for (const clean of probes.splice(0)) clean() })

describe.skipIf(process.platform !== 'win32')('runStreaming quoting through a real .cmd probe', () => {
  it('does not let cmd eat a caret in an argument', async () => {
    // 真的让 cmd 把一个参数回显出来。前几版都不可靠：
    //  - pnpm add --dry-run 在选项解析阶段就失败，spec 从未出现在输出里；
    //  - runStreaming('cmd.cmd', ...) 里的 cmd.cmd 根本不存在，断言只剩
    //    "code 是数字或 null" —— 恒真，能因为任何原因通过。
    // 所以这里写一个真实存在的 .cmd 夹具，让它把收到的第 1 个参数回显出来。
    const probe = await shellProbe('.cmd')
    const caret = 'dsh-ego-browser@^0.9'
    const result = await runStreaming(probe, [caret], { timeoutMs: 30_000 })
    expect(result.code).toBe(0)
    // quoteForCmd 会给含 ^ 的参数加引号，cmd 因此不再把它当转义符。
    // 只要输出里能看到完整的 ^0.9，就说明参数没被吃掉。
    expect(result.output).toContain('@^0.9')
  }, 60_000)

  it('stops cmd from treating > as a redirection', async () => {
    // pkg@>=1.0.0 在未引号时会变成「重定向到 =1.0.0」，参数直接消失。
    const probe = await shellProbe('.cmd')
    const result = await runStreaming(probe, ['pkg@>=1.0.0'], { timeoutMs: 30_000 })
    expect(result.code).toBe(0)
    expect(result.output).toContain('pkg@>=1.0.0')
  }, 60_000)
})
