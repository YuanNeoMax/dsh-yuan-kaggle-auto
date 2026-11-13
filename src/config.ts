/**
 * src/config.ts — the HOST-ONLY half of the configuration surface.
 *
 * Browser code must import `./config-core.ts`, never this file.
 * `@deepseek-ai/schemastery` is a host-provided singleton; it is deliberately
 * external in the host bundle and has no row in the web client module table.
 * Pulling this module into `lib/client.js` makes web boot fail with:
 *   client-modules: require("@deepseek-ai/schemastery") missed the module table
 * The pure constants / reader live in config-core.ts; this file only builds
 * the Loader's schema and re-exports the pure parts for the host entry.
 *
 * Every user-facing field is `.volatile()`: the Loader then takes the
 * live-commit path on save and a settings edit reaches the next engine
 * invocation without a remount. `.volatile()` returns a COPY, so the marked
 * schemas are collected into an object (calling it for its side effect leaves
 * every field non-volatile and the settings service reports
 * "no volatile fields" for the entry — measured on dsh-ego-browser).
 */
import z from '@deepseek-ai/schemastery'
import { LLM_PROVIDERS } from './config-core.ts'

export { ENTRY_ID, DEFAULTS, LLM_PROVIDERS, resolveConfig } from './config-core.ts'
export type { Settings, LlmProvider } from './config-core.ts'

const field = <T>(schema: T): T => (schema as unknown as { volatile(): T }).volatile()

// `.volatile()` RETURNED A COPY, so it must be applied to the map, not
// discarded per field — otherwise every field is non-volatile.
const volatilePrefs = Object.fromEntries(
  Object.entries({
    pythonPath: z.string().description('Python ≥3.10 interpreter. Empty = auto-detect.'),
    venvDir: z.string().description('Engine venv directory. Empty = <DSH_HOME>/kaggle-auto/venv.'),
    workRoot: z.string().description('Competition data and run products. Empty = <DSH_HOME>/kaggle-auto/work.'),
    kaggleCliPath: z.string().description('Kaggle CLI entry. Empty = the one inside the engine venv.'),
    llmProvider: z
      .union(LLM_PROVIDERS.map((value) => z.const(value)) as [never, ...never[]])
      .description('LLM channel for iteration. auto reuses the host configuration.'),
    llmBaseUrl: z.string().description('OpenAI-compatible base URL override.'),
    llmModel: z.string().description('Model id override.'),
    llmApiKey: z.string().role('secret').description('API key. Empty = reuse the host credentials.'),
    uploadProxy: z.string().description('Proxy for the Google storage upload endpoint only. Empty = probe local ports.'),
    threads: z.number().min(1).max(32).step(1).description('Engine threads. 1 is the safe default.'),
    autoSubmit: z.boolean().description('Allow the agent to submit on its own initiative (never bypasses confirm).'),
    requireConfirm: z.boolean().description('Require an explicit confirm argument before submitting.'),
    egoAssist: z.boolean().description('Offer optional ego-browser assistance when it is installed.'),
    egoVersion: z.string().description('Version range for the one-click ego installer.'),
    skillBridgeDir: z.string().description('Optional kaggle-skill checkout. Empty = bridge disabled.'),
    sandboxEnabled: z.boolean().description('Sandbox candidate code (Windows only).'),
    maxRounds: z.number().min(1).max(12).step(1).description('Iteration round ceiling for kaggle_run.'),
  }).map(([key, schema]) => [key, field(schema)]),
)

export const Config = z.object({
  ...volatilePrefs,
  /** Internal: engine build stamp, written by the host after a successful setup. */
  engineVersion: z.string(),
}) as unknown as z<Record<string, unknown>>
