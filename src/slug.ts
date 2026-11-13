/**
 * src/slug.ts — one definition of "a competition slug we will touch".
 *
 * The slug reaches three dangerous places:
 *   · `data/<slug>` on disk (path traversal: `../../etc`),
 *   · a zip extracted into that directory (zip-slip entries),
 *   · argv for the engine CLI (`--refresh` as a slug is parsed as a flag).
 * The engine validates again in `kauto.kapi` — this half exists so the tool
 * and route layers fail fast with a readable sentence instead of an opaque
 * engine error, and so an injected flag never reaches argv at all.
 */

/** Kaggle slugs are lowercase letters, digits and single hyphens (max 80). */
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/

export function isSafeSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value)
}

/**
 * The message used by every caller that rejects a slug.
 *
 * It names the grammar rather than saying "invalid": the common real mistake
 * is pasting a full URL (`https://www.kaggle.com/competitions/titanic`), and
 * that string is not obviously wrong to a user reading "invalid slug".
 */
export const SLUG_HINT =
  'slug 只能由字母、数字、连字符与下划线组成，1-80 字符（例如 titanic）；' +
  '不要带网址前缀或斜杠。'