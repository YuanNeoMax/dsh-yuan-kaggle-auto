/**
 * src/prompt.ts — the model-facing capability note.
 *
 * Kept under 180 characters of instruction per section and injected as ONE
 * section: it competes with every other byte of system prompt, so it says what
 * the model cannot infer (the pipeline order, the submit gate) and nothing it
 * could discover by calling `kaggle_help`.
 */
import type { Settings } from './config.ts'

export function promptText(settings: Settings): string {
  const lines = [
    'Kaggle 竞赛自动化（kauto）已接入。',
    '最短路径：kaggle_run { slug, rounds, submit, confirm }，它会跑 下载→切分→基线→LLM迭代→写提交→(可选)提交→读分。',
    `提交是外部副作用：${settings.requireConfirm ? '必须带 confirm: true 才会真正提交' : '已关闭确认门，但仍需 confirm: true'}，否则只做预检。`,
    // autoSubmit 原来只是一句面板文案：全仓没有任何 `if (settings.autoSubmit)`，
    // 打开它什么都不改变。它的真实语义只能是「模型可以自己决定何时提交」，
    // 而那件事只能由提示词表达 —— 所以接线在这里，且仍然过不了 submitGate。
    settings.autoSubmit
      ? '允许你自己判断提交时机：明显该交的时候可以直接调，但要带上 confirm: true。'
      : '不要自己决定提交：用户明确要求之前只做预检，不要带 confirm。',
    '迭代消耗本地时间与 LLM，不消耗 Kaggle 配额；提交消耗当日配额。',
    '不确定下一步就调 kaggle_help。',
  ]
  return lines.join('\n').slice(0, 900)
}
