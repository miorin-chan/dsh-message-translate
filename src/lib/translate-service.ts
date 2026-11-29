/**
 * Pure Host-side translation orchestration over DSH's `ctx.llm` and optional
 * `ctx.agentDefaultModel` services.
 *
 * Uses structural interfaces and `import type` only so `scripts/build.mjs`
 * never bundles upstream `@deepseek-ai/*` runtime code into `index.js` or `lib/`.
 */

import type { GenerateOptions, LlmCallConfig, PreparedLlmCall } from '@deepseek-ai/dsh-llm'
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_STREAM_TIMEOUT_MS,
  MAX_INPUT_BYTES,
  MAX_INPUT_CHARS,
  buildTranslationPrompt,
  classifyLlmFailure,
  isTargetLanguage,
  parseModelRoute,
} from './protocol.js'
import type {
  ModelCatalogEntry,
  ModelCatalogProvider,
  ModelsCatalogResponse,
  TranslateConfig,
  TranslateStreamEvent,
  TranslationFailure,
} from './protocol.js'
import { formatSseEvent } from './sse.js'

export interface LlmProviderSummary {
  readonly id: string
  readonly name: string
}

export interface LlmModelSummary {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface LlmResolvedModelSummary {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly defaultMaxTokens?: number
  readonly reasoning?: {
    readonly efforts: readonly { readonly id: string }[]
  }
}

export type LlmStreamChunkLike =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'reasoning-delta'; readonly text: string }
  | {
    readonly type: 'finish'
    readonly reason:
      | { readonly kind: 'stop' | 'max-tokens' | 'tool-calls' }
      | { readonly kind: 'error' | 'aborted'; readonly failure: { readonly message: string; readonly code: string; readonly status?: number } }
  }
  | { readonly type: string }

export interface PreparedLlmCallLike {
  readonly config: LlmCallConfig
  stream(options: GenerateOptions): AsyncIterable<LlmStreamChunkLike>
}

export interface LlmServiceLike {
  listProviders(): readonly LlmProviderSummary[]
  listModels(provider: string): Promise<readonly LlmModelSummary[]>
  prepareCall(
    config: LlmCallConfig,
    signal?: AbortSignal,
    configure?: (controls: Omit<LlmCallConfig, 'provider' | 'model'>, model: LlmResolvedModelSummary) => Omit<LlmCallConfig, 'provider' | 'model'>,
  ): Promise<PreparedLlmCallLike | PreparedLlmCall>
}

export interface AgentDefaultModelLike {
  currentSelection(): { readonly provider: string; readonly model: string } | undefined
}

export interface ResolvedRoute {
  readonly provider: string
  readonly model: string
  readonly modelName: string
}

export interface TranslateHandlersDeps {
  readonly llm: LlmServiceLike
  readonly getAgentDefaultModel: () => AgentDefaultModelLike | undefined
  readonly getConfig: () => TranslateConfig
  readonly timeoutMs?: number
  readonly idleTimeoutMs?: number
}

export interface TranslateHandlers {
  models(request: Request): Promise<Response>
  stream(request: Request, signal?: AbortSignal): Promise<Response>
}

const FALLBACK_MAX_TOKENS = 8192

function providerRank(id: string): number {
  if (id === 'deepseek-account') return 0
  if (id === 'deepseek-official') return 1
  return 2
}

/** Order providers consistently with DSH's model selector while keeping relative order for others. */
export function orderProviders<T extends { readonly id: string }>(providers: readonly T[]): T[] {
  return [...providers].sort((left, right) => providerRank(left.id) - providerRank(right.id))
}

async function discoverProviderModels(
  llm: LlmServiceLike,
  providers: readonly LlmProviderSummary[],
): Promise<ModelCatalogProvider[]> {
  const ordered = orderProviders(providers)
  const results = await Promise.allSettled(ordered.map(async (provider) => {
    const models = await llm.listModels(provider.id)
    const entries: ModelCatalogEntry[] = models.map(model => ({
      id: model.id,
      name: model.name,
      ...(model.description === undefined ? {} : { description: model.description }),
    }))
    return { id: provider.id, name: provider.name, models: entries }
  }))

  const catalog: ModelCatalogProvider[] = []
  for (const result of results) {
    if (result.status === 'fulfilled' && result.value.models.length > 0) {
      catalog.push(result.value)
    }
  }
  return catalog
}

function findModelName(
  providers: readonly ModelCatalogProvider[],
  providerId: string,
  modelId: string,
): string | undefined {
  const provider = providers.find(item => item.id === providerId)
  return provider?.models.find(model => model.id === modelId)?.name
}

async function lookupModelName(
  llm: LlmServiceLike,
  providerId: string,
  modelId: string,
  preloaded?: readonly ModelCatalogProvider[],
): Promise<string> {
  if (preloaded !== undefined) {
    return findModelName(preloaded, providerId, modelId) ?? modelId
  }
  try {
    const models = await llm.listModels(providerId)
    return models.find(model => model.id === modelId)?.name ?? modelId
  } catch {
    return modelId
  }
}

/**
 * Resolve the model route in priority order:
 * 1. Explicit request model route
 * 2. Plugin Config model route
 * 3. DSH default model (`agentDefaultModel.currentSelection()`)
 * 4. First discovered model across registered providers
 */
export async function resolveRoute(
  llm: LlmServiceLike,
  agentDefaultModel: AgentDefaultModelLike | undefined,
  configuredModel: string,
  requestedModel?: string,
  preloadedProviders?: readonly ModelCatalogProvider[],
): Promise<ResolvedRoute | undefined> {
  const registeredProviders = llm.listProviders()
  const registeredIds = new Set(registeredProviders.map(provider => provider.id))

  if (requestedModel !== undefined && requestedModel !== '') {
    const parsed = parseModelRoute(requestedModel)
    if (parsed !== undefined && registeredIds.has(parsed.provider)) {
      const modelName = await lookupModelName(llm, parsed.provider, parsed.model, preloadedProviders)
      return { ...parsed, modelName }
    }
  }

  if (configuredModel !== '') {
    const parsed = parseModelRoute(configuredModel)
    if (parsed !== undefined && registeredIds.has(parsed.provider)) {
      const modelName = await lookupModelName(llm, parsed.provider, parsed.model, preloadedProviders)
      return { ...parsed, modelName }
    }
  }

  const defaultSelection = agentDefaultModel?.currentSelection()
  if (
    defaultSelection !== undefined
    && defaultSelection.provider !== ''
    && defaultSelection.model !== ''
    && registeredIds.has(defaultSelection.provider)
  ) {
    const modelName = await lookupModelName(llm, defaultSelection.provider, defaultSelection.model, preloadedProviders)
    return { provider: defaultSelection.provider, model: defaultSelection.model, modelName }
  }

  const catalog = preloadedProviders ?? await discoverProviderModels(llm, registeredProviders)
  for (const provider of catalog) {
    const first = provider.models[0]
    if (first !== undefined) {
      return { provider: provider.id, model: first.id, modelName: first.name }
    }
  }
  return undefined
}

/** Collect all registered providers with models together with the default fallback route. */
export async function listAvailableModels(
  llm: LlmServiceLike,
  agentDefaultModel: AgentDefaultModelLike | undefined,
): Promise<ModelsCatalogResponse> {
  const providers = await discoverProviderModels(llm, llm.listProviders())
  const defaultRoute = await resolveRoute(llm, agentDefaultModel, '', undefined, providers)
  return {
    defaultRoute: defaultRoute ?? null,
    providers,
  }
}

function jsonError(status: number, reason: TranslationFailure, message?: string): Response {
  return Response.json(
    { error: message === undefined ? { reason } : { reason, message } },
    { status, headers: { 'Cache-Control': 'no-store' } },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readErrorFailure(error: unknown): { readonly code?: string; readonly status?: number } {
  if (typeof error !== 'object' || error === null) return {}
  const record = error as {
    code?: unknown
    status?: unknown
    failure?: { code?: unknown; status?: unknown }
  }
  const code = typeof record.failure?.code === 'string'
    ? record.failure.code
    : typeof record.code === 'string'
      ? record.code
      : undefined
  const status = typeof record.failure?.status === 'number'
    ? record.failure.status
    : typeof record.status === 'number'
      ? record.status
      : undefined
  return { code, status }
}

/** Build the Host HTTP handlers for model discovery and SSE streaming translation. */
export function createTranslateHandlers(deps: TranslateHandlersDeps): TranslateHandlers {
  const overallTimeoutMs = deps.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS
  const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const encoder = new TextEncoder()

  return {
    async models(): Promise<Response> {
      const catalog = await listAvailableModels(deps.llm, deps.getAgentDefaultModel())
      return Response.json(catalog, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      })
    },

    async stream(request: Request, signal: AbortSignal = request.signal): Promise<Response> {
      let rawBody: unknown
      try {
        rawBody = await request.json()
      } catch {
        return jsonError(400, 'invalid-request')
      }
      if (!isRecord(rawBody)) return jsonError(400, 'invalid-request')

      const text = rawBody.text
      const target = rawBody.target
      const requestedModel = rawBody.model

      if (typeof text !== 'string' || text.trim() === '') {
        return jsonError(400, 'empty')
      }
      if (text.length > MAX_INPUT_CHARS || Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
        return jsonError(413, 'too-long')
      }
      if (typeof target !== 'string' || !isTargetLanguage(target)) {
        return jsonError(400, 'invalid-request')
      }
      if (requestedModel !== undefined && typeof requestedModel !== 'string') {
        return jsonError(400, 'invalid-request')
      }

      const config = deps.getConfig()
      const route = await resolveRoute(deps.llm, deps.getAgentDefaultModel(), config.model, requestedModel)
      if (route === undefined) {
        return jsonError(503, 'no-model')
      }

      const { system, userMessage } = buildTranslationPrompt(text, target)
      const streamAbort = new AbortController()
      let cancelled = false

      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false
          let timedOut = false
          let overallTimer: ReturnType<typeof setTimeout> | undefined
          let idleTimer: ReturnType<typeof setTimeout> | undefined
          const combined = AbortSignal.any([signal, streamAbort.signal])

          const safeEnqueue = (event: TranslateStreamEvent): void => {
            if (closed || cancelled) return
            try {
              controller.enqueue(encoder.encode(formatSseEvent(event)))
            } catch {
              closed = true
            }
          }

          const resetIdleTimer = (): void => {
            if (idleTimer !== undefined) clearTimeout(idleTimer)
            if (idleTimeoutMs <= 0) return
            idleTimer = setTimeout(() => {
              timedOut = true
              streamAbort.abort()
            }, idleTimeoutMs)
          }

          if (overallTimeoutMs > 0) {
            overallTimer = setTimeout(() => {
              timedOut = true
              streamAbort.abort()
            }, overallTimeoutMs)
          }
          resetIdleTimer()

          try {
            let resolvedModelName = route.modelName
            const call = await deps.llm.prepareCall(
              { provider: route.provider, model: route.model },
              combined,
              (controls, resolvedModel) => {
                if (
                  resolvedModel.name !== ''
                  && (route.modelName === route.model || resolvedModel.name !== resolvedModel.id)
                ) {
                  resolvedModelName = resolvedModel.name
                }
                const effort = resolvedModel.reasoning?.efforts[0]?.id
                const needsFallbackMax = controls.maxTokens === undefined && resolvedModel.defaultMaxTokens === undefined
                return {
                  ...controls,
                  ...(effort === undefined ? {} : { reasoningEffort: effort as LlmCallConfig['reasoningEffort'] }),
                  ...(needsFallbackMax ? { maxTokens: FALLBACK_MAX_TOKENS } : {}),
                }
              },
            )
            if (combined.aborted) {
              if (timedOut) safeEnqueue({ type: 'error', reason: 'timeout' })
              return
            }

            safeEnqueue({
              type: 'meta',
              provider: route.provider,
              model: route.model,
              modelName: resolvedModelName,
              target,
            })

            const options: GenerateOptions = {
              ...call.config,
              system,
              messages: [{ role: 'user', content: [{ type: 'text', text: userMessage }] }],
              signal: combined,
            }

            let emittedText = false
            let sawTerminal = false

            for await (const chunk of call.stream(options)) {
              resetIdleTimer()
              if (combined.aborted) break

              if (chunk.type === 'text-delta' && typeof (chunk as { text?: unknown }).text === 'string') {
                const deltaText = (chunk as { text: string }).text
                if (deltaText !== '') {
                  emittedText = true
                  safeEnqueue({ type: 'delta', text: deltaText })
                }
                continue
              }

              if (chunk.type === 'finish') {
                sawTerminal = true
                const reason = (chunk as Extract<LlmStreamChunkLike, { type: 'finish' }>).reason
                switch (reason.kind) {
                  case 'stop':
                  case 'max-tokens':
                    safeEnqueue(emittedText ? { type: 'done' } : { type: 'error', reason: 'empty' })
                    break
                  case 'tool-calls':
                    safeEnqueue(emittedText ? { type: 'done' } : { type: 'error', reason: 'provider' })
                    break
                  case 'error':
                    safeEnqueue({
                      type: 'error',
                      reason: classifyLlmFailure(reason.failure.code, reason.failure.status),
                    })
                    break
                  case 'aborted':
                    if (timedOut) {
                      safeEnqueue({ type: 'error', reason: 'timeout' })
                    } else if (!signal.aborted) {
                      safeEnqueue({ type: 'error', reason: 'aborted' })
                    }
                    break
                }
              }
            }

            if (!sawTerminal) {
              if (timedOut) {
                safeEnqueue({ type: 'error', reason: 'timeout' })
              } else if (!signal.aborted && !cancelled) {
                safeEnqueue(emittedText ? { type: 'done' } : { type: 'error', reason: 'empty' })
              }
            }
          } catch (error) {
            if (timedOut) {
              safeEnqueue({ type: 'error', reason: 'timeout' })
            } else if (!signal.aborted && !cancelled) {
              const { code, status } = readErrorFailure(error)
              safeEnqueue({ type: 'error', reason: classifyLlmFailure(code, status) })
            }
          } finally {
            if (overallTimer !== undefined) clearTimeout(overallTimer)
            if (idleTimer !== undefined) clearTimeout(idleTimer)
            if (!closed) {
              closed = true
              try {
                controller.close()
              } catch {
                // Reader may have cancelled concurrently.
              }
            }
          }
        },

        cancel() {
          cancelled = true
          streamAbort.abort()
        },
      })

      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          'X-Accel-Buffering': 'no',
        },
      })
    },
  }
}
