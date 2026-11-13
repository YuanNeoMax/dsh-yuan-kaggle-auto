/**
 * src/config-core.ts — the dependency-free half of the configuration surface.
 *
 * This module is safe for the browser bundle. `src/config.ts` owns the host-side
 * Loader schema; it is built on a host-only peer package that has no row in the
 * web client module table. Importing that file from client code drags the peer
 * into the web bundle and makes web boot abort ("missed the module table").
 * Keep everything here plain TypeScript: no runtime imports, no peer packages.
 *
 * Two readers, one source of truth:
 *   - the host imports the schema so DSH validates the Loader entry and the
 *     settings form can render fields;
 *   - the client imports `DEFAULTS` + `resolveConfig` (plain TS) so the browser
 *     bundle stays small.
 */
/** The Loader entry id; also the settings namespace and the client row key. */
export const ENTRY_ID = 'yuan-kaggle-auto'

export type LlmProvider =
  | 'auto'
  | 'ofm'
  | 'deepseek'
  | 'trae'
  | 'openai'
  | 'dashscope'
  | 'siliconflow'
  | 'openrouter'
  | 'custom'

export interface Settings {
  /** Node-executable name or absolute path to a Python ≥3.10 interpreter. Empty = auto-detect. */
  pythonPath: string
  /** Where the engine venv lives. Empty = <DSH_HOME>/kaggle-auto/venv. */
  venvDir: string
  /** Where competition data, splits and run products go. Empty = <DSH_HOME>/kaggle-auto/work. */
  workRoot: string
  /** Kaggle CLI entry. Empty = the `kaggle` inside the engine venv. */
  kaggleCliPath: string
  /**
   * LLM channel for feature-engineering iteration. `auto` reuses whatever the
   * host already configured (DSH gateway / our-free-model / provider keys), so
   * the common case needs no key at all.
   */
  llmProvider: LlmProvider
  /** Override the provider base URL (OpenAI-compatible). */
  llmBaseUrl: string
  /** Override the model id. */
  llmModel: string
  /** Optional API key. Empty = reuse the host's credentials. */
  llmApiKey: string
  /**
   * Proxy used ONLY to reach the Google storage endpoint that Kaggle's
   * submission upload lands on. Empty = probe common local ports.
   * Kaggle's own domains always bypass the proxy (a system proxy breaks their TLS).
   */
  uploadProxy: string
  /** LightGBM / OpenMP threads. 1 is the safe default — n_jobs>1 can hang here. */
  threads: number
  /**
   * Whether the agent may call `kaggle_submit` / `kaggle_run --submit` on its
   * own initiative. It never bypasses `requireConfirm`.
   */
  autoSubmit: boolean
  /** When true, a submission needs an explicit `confirm: true` argument. Recommended. */
  requireConfirm: boolean
  /** Advertise optional ego-browser assistance to the model when it is available. */
  egoAssist: boolean
  /** Version range installed by the one-click ego installer. */
  egoVersion: string
  /** Optional vendored kaggle-skill checkout. Empty = bridge disabled (everything still works). */
  skillBridgeDir: string
  /** Use the OS sandbox for candidate code. Windows only; a no-op elsewhere. */
  sandboxEnabled: boolean
  /** Upper bound for `kaggle_run` iteration rounds. */
  maxRounds: number
}

export const DEFAULTS: Settings = {
  pythonPath: '',
  venvDir: '',
  workRoot: '',
  kaggleCliPath: '',
  llmProvider: 'auto',
  llmBaseUrl: '',
  llmModel: '',
  llmApiKey: '',
  uploadProxy: '',
  threads: 1,
  autoSubmit: false,
  requireConfirm: true,
  egoAssist: true,
  egoVersion: '^0.9',
  skillBridgeDir: '',
  sandboxEnabled: true,
  maxRounds: 4,
}

export const LLM_PROVIDERS: readonly LlmProvider[] = [
  'auto', 'ofm', 'deepseek', 'trae', 'openai', 'dashscope', 'siliconflow', 'openrouter', 'custom',
]

const trim = (value: unknown, fallback: string, max = 1024): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : fallback

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback

const int = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback

/**
 * Tolerant reader for the Loader entry config.
 *
 * `.volatile()` fields arrive as `{ get() }` references once the settings
 * service owns them, so each value is unwrapped before validation. Anything
 * unrecognised falls back to the default instead of failing the entry —
 * a bad field must never take the plugin down.
 */
export function resolveConfig(raw: unknown): Settings {
  const out: Record<string, unknown> = {}
  if (raw !== null && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      out[key] =
        value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
          ? (value as { get: () => unknown }).get()
          : value
    }
  }
  const provider = out.llmProvider
  return {
    pythonPath: trim(out.pythonPath, DEFAULTS.pythonPath),
    venvDir: trim(out.venvDir, DEFAULTS.venvDir),
    workRoot: trim(out.workRoot, DEFAULTS.workRoot),
    kaggleCliPath: trim(out.kaggleCliPath, DEFAULTS.kaggleCliPath),
    llmProvider:
      typeof provider === 'string' && (LLM_PROVIDERS as readonly string[]).includes(provider)
        ? (provider as LlmProvider)
        : DEFAULTS.llmProvider,
    llmBaseUrl: trim(out.llmBaseUrl, DEFAULTS.llmBaseUrl),
    llmModel: trim(out.llmModel, DEFAULTS.llmModel, 128),
    llmApiKey: trim(out.llmApiKey, DEFAULTS.llmApiKey),
    uploadProxy: trim(out.uploadProxy, DEFAULTS.uploadProxy, 256),
    threads: int(out.threads, DEFAULTS.threads, 1, 32),
    autoSubmit: bool(out.autoSubmit, DEFAULTS.autoSubmit),
    requireConfirm: bool(out.requireConfirm, DEFAULTS.requireConfirm),
    egoAssist: bool(out.egoAssist, DEFAULTS.egoAssist),
    egoVersion: trim(out.egoVersion, DEFAULTS.egoVersion, 64) || DEFAULTS.egoVersion,
    skillBridgeDir: trim(out.skillBridgeDir, DEFAULTS.skillBridgeDir),
    sandboxEnabled: bool(out.sandboxEnabled, DEFAULTS.sandboxEnabled),
    maxRounds: int(out.maxRounds, DEFAULTS.maxRounds, 1, 12),
  }
}
