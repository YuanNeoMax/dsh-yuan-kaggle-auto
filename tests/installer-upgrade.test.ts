import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installCompanion, meetsMinimum } from '../src/installer.ts'

function makeProfile(root: string, installedVersion: string, declaredRange?: string): string {
  const dir = join(root, 'profiles', 'desktop')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'p',
    dependencies: { 'dsh-ego-browser': declaredRange ?? installedVersion },
    dsh: { profile: { bundles: ['dsh-ego-browser'] } },
  }))
  const inst = join(dir, 'node_modules', 'dsh-ego-browser')
  mkdirSync(inst, { recursive: true })
  writeFileSync(join(inst, 'package.json'), JSON.stringify({ name: 'dsh-ego-browser', version: installedVersion }))
  return dir
}

/** Reliable pnpm stub: node -e writes files (echo quoting breaks under cmd.exe). */
function stubPnpm(root: string, version: string): string {
  const isWin = process.platform === 'win32'
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const marker = join(root, 'pnpm-called')
  const writePkg = `node -e "const fs=require('fs');fs.mkdirSync('node_modules/dsh-ego-browser',{recursive:true});fs.writeFileSync('node_modules/dsh-ego-browser/package.json',JSON.stringify({name:'dsh-ego-browser',version:'${version}'}));const f='package.json';const m=JSON.parse(fs.readFileSync(f,'utf8'));m.dependencies=m.dependencies||{};m.dependencies['dsh-ego-browser']='${version}';fs.writeFileSync(f,JSON.stringify(m,null,2))"`
  const cmd = isWin
    ? ['@echo off', `echo called> "${marker}"`, writePkg, 'exit /b 0', ''].join('\r\n')
    : ['#!/bin/sh', `touch "${marker}"`, writePkg, 'exit 0', ''].join('\n')
  writeFileSync(join(bin, isWin ? 'pnpm.cmd' : 'pnpm'), cmd, { mode: 0o755 })
  return marker
}

function setPath(root: string): string | undefined {
  const saved = process.env.PATH
  process.env.PATH = `${join(root, 'bin')}${process.platform === 'win32' ? ';' : ':'}${saved ?? ''}`
  return saved
}

describe('installer auto-upgrade — version comparison', () => {
  it('meetsMinimum parses ranges without mistaking ^0.9 for >=0.9.0-only', () => {
    expect(meetsMinimum('0.9.14', '^0.9')).toBe(true)
    expect(meetsMinimum('0.14.2', '^0.9')).toBe(true)
    expect(meetsMinimum('0.9.0', '^0.9.14')).toBe(false)
    expect(meetsMinimum('0.9.14', '0.9.14')).toBe(true)
    expect(meetsMinimum('0.9.0', 'latest')).toBe(true)
    expect(meetsMinimum('', '^0.9')).toBe(false)
  })

  it('reports already when the installed copy satisfies the request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ykg-up-ok-'))
    const saved = setPath(root)
    try {
      makeProfile(root, '0.9.14')
      const marker = stubPnpm(root, '0.9.99')
      const out = await installCompanion(
        { spec: 'dsh-ego-browser@^0.9', entryId: 'ego-browser', packageName: 'dsh-ego-browser', profile: 'desktop' },
        { create: async () => ({}) },
        { ...process.env, DSH_HOME: root },
      )
      expect(out.already).toBe(true)
      expect(existsSync(marker)).toBe(false)
    } finally {
      if (saved !== undefined) process.env.PATH = saved
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('upgrades an older copy instead of reporting already', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ykg-up-old-'))
    const saved = setPath(root)
    try {
      makeProfile(root, '0.9.0', '0.9.0')
      const marker = stubPnpm(root, '0.9.14')
      const out = await installCompanion(
        { spec: 'dsh-ego-browser@^0.9.14', entryId: 'ego-browser', packageName: 'dsh-ego-browser', profile: 'desktop' },
        { create: async () => ({}) },
        { ...process.env, DSH_HOME: root },
      )
      expect(out.ok).toBe(true)
      expect(out.already).not.toBe(true)
      expect(existsSync(marker)).toBe(true)
      expect(out.version).toBe('0.9.14')
      const v = JSON.parse(readFileSync(join(root, 'profiles', 'desktop', 'node_modules', 'dsh-ego-browser', 'package.json'), 'utf8')) as { version: string }
      expect(v.version).toBe('0.9.14')
    } finally {
      if (saved !== undefined) process.env.PATH = saved
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('never downgrades a newer copy to an older request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ykg-up-new-'))
    const saved = setPath(root)
    try {
      makeProfile(root, '0.14.2', '0.14.2')
      const marker = stubPnpm(root, '0.9.14')
      const out = await installCompanion(
        { spec: 'dsh-ego-browser@^0.9', entryId: 'ego-browser', packageName: 'dsh-ego-browser', profile: 'desktop' },
        { create: async () => ({}) },
        { ...process.env, DSH_HOME: root },
      )
      expect(out.already).toBe(true)
      expect(existsSync(marker)).toBe(false)
    } finally {
      if (saved !== undefined) process.env.PATH = saved
      rmSync(root, { recursive: true, force: true })
    }
  })
})
