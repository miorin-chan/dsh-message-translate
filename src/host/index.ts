/**
 * Host half of `dsh-message-translate`.
 *
 * Exposes authenticated `/api/dsh-message-translate.*` routes for discovering
 * models configured in DSH (`ctx.llm`) and streaming Markdown-preserving
 * translations via SSE. Plugin settings (`model`, `targetLanguage`) are declared
 * as volatile Config fields so edits in the detail page take effect live
 * without restarting the plugin.
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
// Bundled from @deepseek-ai/schemastery 3.19.0, src/index.ts (object, string).
import z from '@deepseek-ai/schemastery'
import { registerFetchRoutes } from '@miorin/dsh-http-bridge/host'
import { disableAutoSettingsForm, readVolatile } from '@miorin/dsh-plugin-knobs-ui/host'
import {
  DEFAULT_CONFIG,
  ENTRY_ID,
  TRANSLATE_MODELS_PATH,
  TRANSLATE_STREAM_PATH,
} from '../lib/protocol.js'
import {
  createTranslateHandlers,
  type AgentDefaultModelLike,
  type LlmServiceLike,
} from '../lib/translate-service.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentDefaultModel?: AgentDefaultModelLike
  }
}

export interface HostConfig {
  readonly model?: Volatile<string> | string
  readonly targetLanguage?: Volatile<string> | string
}

export const inject = ['connection', 'llm'] satisfies (keyof Context)[]

type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'fiber' | 'get' | 'inject'>

export const Config = z.object({
  model: z.string().default(DEFAULT_CONFIG.model).volatile(),
  targetLanguage: z.string().default(DEFAULT_CONFIG.targetLanguage).volatile(),
})

export function apply(ctx: PluginContext, config?: HostConfig): void {
  disableAutoSettingsForm(ctx)

  const handlers = createTranslateHandlers({
    llm: ctx.llm as unknown as LlmServiceLike,
    getAgentDefaultModel: () => ctx.get('agentDefaultModel'),
    getConfig: () => ({
      model: readVolatile(config?.model, DEFAULT_CONFIG.model),
      targetLanguage: readVolatile(config?.targetLanguage, DEFAULT_CONFIG.targetLanguage),
    }),
  })

  registerFetchRoutes(ctx, [
    {
      path: TRANSLATE_MODELS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      handle: request => handlers.models(request),
    },
    {
      path: TRANSLATE_STREAM_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      handle: (request, { signal }) => handlers.stream(request, signal),
    },
  ], { description: `${ENTRY_ID}: routes` })
}
