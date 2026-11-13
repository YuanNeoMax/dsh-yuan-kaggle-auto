import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * README 里的数字没有编译器检查。
 *
 * 「哪个工具写了、哪个没写」由 engine/tests/test_docs_sync.py 双向检查（那边能直接读 README）。
 * 它查不了一件事：**数字对不对** —— 它只验证「有一个数字」，不验证那个数字等于实际。
 * 2026-11-14 实测：写着「23 个 kaggle_* 工具」（实际 26）、「引擎的 66 项回归测试」（实际 86）、
 * 「vitest 231 项」（实际 340），而三处都被 test_docs_sync 绿着放过。
 *
 * 这里只补数字：数量对不上时改成实测值，不要改断言。
 */

const root = process.cwd();
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const toolsSrc = readFileSync(join(root, 'src', 'tools.ts'), 'utf8');

const registered = [...toolsSrc.matchAll(/name: '(kaggle_[a-z0-9_]+)'/g)].map((m) => m[1] as string);

describe('README: the tool count it states', () => {
  it('parses the source, so an empty list cannot pass', () => {
    expect(registered.length).toBeGreaterThan(20);
  });

  it('equals the number of tools that are actually registered', () => {
    const m = /([0-9]+) 个 `kaggle_\*` 工具/.exec(readme);
    expect(m, 'README 没有写工具数量').not.toBeNull();
    expect(Number(m?.[1])).toBe(registered.length);
  });
});

describe('README: the engine test count it states', () => {
  it('equals what run_all_tests registers', () => {
    const reg = readFileSync(join(root, 'engine', 'run_all_tests.py'), 'utf8');
    const registeredCount = [...reg.matchAll(/^\s+"(test_[a-z0-9_]+\.py)",/gm)].length;
    expect(registeredCount).toBeGreaterThan(50);
    const claims = [
      ...readme.matchAll(/(?:回归测试|引擎 Python 回归)\D{0,8}([0-9]+) 项/g),
      ...readme.matchAll(/([0-9]+) 项回归测试/g),
    ].map((m) => Number(m[1]));
    expect(claims.length, 'README 里没有引擎测试数量声明').toBeGreaterThan(0);
    for (const value of claims) expect(value).toBe(registeredCount);
  });
});

describe('README: the vitest count', () => {
  // 核对它要再跑一遍 vitest，所以只断言这个数字存在且量级合理；
  // 每次改测试时手工同步，`npx vitest run` 的最后一行就是真值。
  it('names a number a reader could check', () => {
    const m = /vitest（TS 层，([0-9]+) 项）/.exec(readme);
    expect(m, 'README 开发段没有 vitest 数量声明').not.toBeNull();
    expect(Number(m?.[1])).toBeGreaterThan(200);
  });
});
