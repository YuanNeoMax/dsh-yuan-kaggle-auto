/**
 * src/host-model.ts — read the Harness input-box model and hand it to the engine.
 *
 * The Kaggle model picker follows the host agentDefaultModel service — the
 * same one the chat input box uses. Its currentSelection() is the live
 * {provider, model, reasoningEffort}. Every engine LLM call routes through the
 * DSH channel-pack gateway, which dispatches by provider/model id, so passing
 * the selected model id + effort into the engine makes the two agree.
 *
 * The provider id is DSH-internal and is never exported to the engine. Manual
 * settings (llmModel / llmBaseUrl) always win over the host selection.
 */
import type { Settings } from './config-core.ts'

export interface HostModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

type Ctx = { get?: (name: string) => unknown }

/** Read the live selection from the host agentDefaultModel service. */
export function readHostModelSelection(ctx: Ctx): HostModelSelection | undefined {
  let svc: unknown
  try { svc = ctx.get?.('agentDefaultModel') } catch { return undefined }
  if (!svc || typeof svc !== 'object') return undefined
  const current = (svc as { currentSelection?: unknown }).currentSelection
  if (typeof current !== 'function') return undefined
  let raw: unknown
  try { raw = (current as () => unknown).call(svc) } catch { return undefined }
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.provider !== 'string' || value.provider === '') return undefined
  if (typeof value.model !== 'string' || value.model === '') return undefined
  const out: HostModelSelection = { provider: value.provider, model: value.model }
  if (typeof value.reasoningEffort === 'string' && value.reasoningEffort !== '') {
    out.reasoningEffort = value.reasoningEffort
  }
  return out
}

/** Turn the host selection into engine env overrides. */
export function hostModelEnv(settings: Settings, selection: HostModelSelection | undefined): NodeJS.ProcessEnv {
  if (!selection) return {}
  if (settings.llmBaseUrl.trim()) return {}
  const env: NodeJS.ProcessEnv = {}
  if (!settings.llmModel.trim()) env.KAUTO_LLM_MODEL = selection.model
  const effort = selection.reasoningEffort ? selection.reasoningEffort.trim().toLowerCase() : ''
  if (effort && effort !== 'off' && effort !== 'none') {
    env.KAUTO_LLM_EFFORT = selection.reasoningEffort
  }
  return env
}
