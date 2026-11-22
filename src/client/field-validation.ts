import type { Settings } from '../config-core.ts'

/** The exact bounds resolveConfig() clamps to — one source of truth for the form. */
export const FIELD_LIMITS: Partial<Record<keyof Settings, { min: number; max: number }>> = {
  threads: { min: 1, max: 32 },
  maxRounds: { min: 1, max: 12 },
}

/**
 * Field-level validation, keyed by the persisted setting name.
 * Only numeric fields have hard bounds; a message means 'do not save this'.
 */
export function validateFieldValue(
  key: keyof Settings | string,
  value: string | number | boolean | undefined,
): string | undefined {
  const limit = (FIELD_LIMITS as Record<string, { min: number; max: number } | undefined>)[key]
  if (!limit) return undefined
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  if (raw === '') return '请填写数字'
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return '请输入有效数字'
  if (!Number.isInteger(parsed)) return '请输入整数'
  if (parsed < limit.min || parsed > limit.max) return '范围为 ' + limit.min + '–' + limit.max
  return undefined
}