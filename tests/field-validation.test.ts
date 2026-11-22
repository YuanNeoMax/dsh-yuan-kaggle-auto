import { describe, expect, it } from 'vitest'
import { FIELD_LIMITS, validateFieldValue } from '../src/client/field-validation.ts'

describe('settings: numeric fields validate on their real bounds', () => {
  it('publishes the same bounds resolveConfig clamps to', () => {
    expect(FIELD_LIMITS.threads).toEqual({ min: 1, max: 32 })
    expect(FIELD_LIMITS.maxRounds).toEqual({ min: 1, max: 12 })
  })
  it('rejects threads outside 1..32 with a field-level message', () => {
    expect(validateFieldValue('threads', '0')).toMatch(/1[–-]32/)
    expect(validateFieldValue('threads', '33')).toMatch(/1[–-]32/)
    expect(validateFieldValue('threads', '4')).toBeUndefined()
  })
  it('rejects maxRounds outside 1..12', () => {
    expect(validateFieldValue('maxRounds', '0')).toMatch(/1[–-]12/)
    expect(validateFieldValue('maxRounds', '13')).toMatch(/1[–-]12/)
    expect(validateFieldValue('maxRounds', '4')).toBeUndefined()
  })
  it('rejects a number field that is empty or not numeric', () => {
    expect(validateFieldValue('threads', '')).toBeTruthy()
    expect(validateFieldValue('threads', 'abc')).toBeTruthy()
  })
  it('leaves text and select fields alone', () => {
    expect(validateFieldValue('llmModel', 'anything')).toBeUndefined()
    expect(validateFieldValue('llmProvider', 'auto')).toBeUndefined()
  })
})