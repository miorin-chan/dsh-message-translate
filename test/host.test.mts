import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, Config, inject } from '../index.js'
import { MAX_INPUT_CHARS, TRANSLATE_MODELS_PATH, TRANSLATE_STREAM_PATH } from '../lib/protocol.js'
import { readSseStream } from '../lib/sse.js'
import { createTranslateHandlers } from '../lib/translate-service.js'

function createFakeHost(options: {
  providers?: Array<{ id: string; name: string }>
  modelsByProvider?: Record<string, Array<{ provider: string; id: string; name: string }> | Error>
  defaultModel?: { provider: string; model: string }
  resolvedByRoute?: Record<string, { provider: string; id: string; name: string; defaultMaxTokens?: number; reasoning?: { efforts: Array<{ id: string }> } }>
  onStream?: (genOptions: Record<string, unknown>) => AsyncIterable<Record<string, unknown>>
} = {}) {
  const routes = new Map<string, { path: string; methods: string[]; fetch: (req: Request) => Promise<Response> }>()
  const unregistered: string[] = []
  const settingsConfigs: Array<{ auto?: boolean }> = []
  const effects: Array<() => unknown> = []

  const providers = options.providers ?? [
    { id: 'custom', name: 'Custom' },
    { id: 'deepseek-official', name: 'DeepSeek API' },
    { id: 'deepseek-account', name: 'DeepSeek Account' },
  ]
  const modelsByProvider = options.modelsByProvider ?? {
    custom: [{ provider: 'custom', id: 'local-mt', name: 'Local MT' }],
    'deepseek-official': [{ provider: 'deepseek-official', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    'deepseek-account': [{ provider: 'deepseek-account', id: 'deepseek-v3', name: 'DeepSeek V3' }],
  }

  const llm = {
    listProviders: () => providers,
    async listModels(provider: string) {
      const entry = modelsByProvider[provider]
      if (entry instanceof Error) throw entry
      return entry ?? []
    },
    async prepareCall(config: { provider: string; model: string }, _signal?: AbortSignal, configure?: (controls: Record<string, unknown>, model: Record<string, unknown>) => Record<string, unknown>) {
      const resolved = options.resolvedByRoute?.[`${config.provider}::${config.model}`] ?? {
        provider: config.provider,
        id: config.model,
        name: config.model,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] },
      }
      const { provider, model, ...controls } = config
      const updated = configure ? configure(controls, resolved) : controls
      const frozenConfig = Object.freeze({ provider, model, ...updated })
      return {
        config: frozenConfig,
        stream(genOptions: Record<string, unknown>) {
          assert.equal(genOptions.provider, frozenConfig.provider)
          assert.equal(genOptions.model, frozenConfig.model)
          assert.equal(genOptions.reasoningEffort, frozenConfig.reasoningEffort)
          assert.equal(genOptions.maxTokens, frozenConfig.maxTokens)
          if (options.onStream) return options.onStream(genOptions)
          return (async function* () {
            yield { type: 'reasoning-delta', text: 'internal thoughts' }
            yield { type: 'text-delta', text: '你好' }
            yield { type: 'text-delta', text: '世界' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      }
    },
  }

  const ctx = {
    fiber: { entry: { id: 'dsh-message-translate' } },
    llm,
    connection: {
      fetch: {
        register(route: { path: string; methods: string[]; fetch: (req: Request) => Promise<Response> }) {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
            unregistered.push(route.path)
          }
        },
      },
    },
    get(key: string) {
      if (key === 'agentDefaultModel' && options.defaultModel !== undefined) {
        return { currentSelection: () => options.defaultModel }
      }
      return undefined
    },
    inject(deps: string[], callback: (scope: unknown) => void) {
      if (deps.includes('settings')) {
        callback({
          effect(fn: () => () => void) {
            const dispose = fn()
            effects.push(dispose)
            return dispose
          },
          settings: {
            configure(presentation: { auto?: boolean }) {
              settingsConfigs.push(presentation)
              return () => {}
            },
          },
        })
      }
    },
    effect(fn: () => () => Promise<void> | void) {
      const dispose = fn()
      effects.push(dispose)
      return dispose
    },
  }

  return { ctx, routes, unregistered, settingsConfigs, effects }
}

async function collectSse(response: Response) {
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  assert.ok(response.body)
  const events: unknown[] = []
  await readSseStream(response.body, event => { events.push(event) })
  return events
}

test('declares required Host services and Config schema defaults', () => {
  assert.deepEqual([...inject].sort(), ['connection', 'llm'])
  assert.ok(Config)
})

test('registers models/stream routes and unregisters them on unload', async () => {
  const { ctx, routes, unregistered, settingsConfigs, effects } = createFakeHost()
  apply(ctx as never, { model: '', targetLanguage: 'auto' })

  assert.deepEqual(settingsConfigs, [{ auto: false }])
  assert.ok(routes.has(TRANSLATE_MODELS_PATH))
  assert.ok(routes.has(TRANSLATE_STREAM_PATH))
  assert.deepEqual(routes.get(TRANSLATE_MODELS_PATH)?.methods, ['GET'])
  assert.deepEqual(routes.get(TRANSLATE_STREAM_PATH)?.methods, ['POST'])

  for (const dispose of effects) await dispose()
  assert.equal(routes.size, 0)
  assert.deepEqual(unregistered.sort(), [TRANSLATE_MODELS_PATH, TRANSLATE_STREAM_PATH].sort())
})

test('orders providers, tolerates failing listModels adapters, and returns defaultRoute', async () => {
  const { ctx, routes } = createFakeHost({
    providers: [
      { id: 'ollama', name: 'Ollama' },
      { id: 'broken', name: 'Broken' },
      { id: 'empty', name: 'Empty' },
      { id: 'deepseek-official', name: 'DeepSeek API' },
      { id: 'deepseek-account', name: 'DeepSeek Account' },
    ],
    modelsByProvider: {
      ollama: [{ provider: 'ollama', id: 'qwen3:8b', name: 'Qwen 3 8B' }],
      broken: new Error('unreachable'),
      empty: [],
      'deepseek-official': [{ provider: 'deepseek-official', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      'deepseek-account': [{ provider: 'deepseek-account', id: 'deepseek-v3', name: 'DeepSeek V3' }],
    },
    defaultModel: { provider: 'deepseek-official', model: 'deepseek-chat' },
  })
  apply(ctx as never)

  const response = await routes.get(TRANSLATE_MODELS_PATH)!.fetch(new Request('http://dsh.local/api/dsh-message-translate.models'))
  assert.equal(response.status, 200)
  const payload = await response.json() as {
    defaultRoute: { provider: string; model: string; modelName: string }
    providers: Array<{ id: string; models: Array<{ id: string }> }>
  }
  assert.deepEqual(payload.defaultRoute, {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
    modelName: 'DeepSeek Chat',
  })
  assert.deepEqual(payload.providers.map(p => p.id), ['deepseek-account', 'deepseek-official', 'ollama'])
})

test('streams SSE meta, deltas, done while choosing minimal reasoning effort and honoring route precedence', async () => {
  const observedCalls: Array<Record<string, unknown>> = []
  let configuredModel = ''
  const { ctx, routes } = createFakeHost({
    defaultModel: { provider: 'deepseek-account', model: 'deepseek-v3' },
    onStream(genOptions) {
      observedCalls.push(genOptions)
      return (async function* () {
        yield { type: 'reasoning-delta', text: 'hidden' }
        yield { type: 'text-delta', text: '部分1' }
        yield { type: 'text-delta', text: '部分2' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  })
  apply(ctx as never, {
    model: { get: () => configuredModel } as never,
    targetLanguage: { get: () => 'auto' } as never,
  })

  const streamRoute = routes.get(TRANSLATE_STREAM_PATH)!

  // 1. Falls back to agentDefaultModel when neither request nor config selects a model.
  const resDefault = await streamRoute.fetch(new Request('http://dsh.local/api/dsh-message-translate.stream', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  assert.deepEqual(await collectSse(resDefault), [
    { type: 'meta', provider: 'deepseek-account', model: 'deepseek-v3', modelName: 'DeepSeek V3', target: 'zh-CN' },
    { type: 'delta', text: '部分1' },
    { type: 'delta', text: '部分2' },
    { type: 'done' },
  ])
  assert.equal(observedCalls[0].provider, 'deepseek-account')
  assert.equal(observedCalls[0].reasoningEffort, 'off')
  assert.equal(observedCalls[0].maxTokens, 8192)

  // 2. Volatile Config overrides agentDefaultModel live.
  configuredModel = 'deepseek-official::deepseek-chat'
  const resConfig = await streamRoute.fetch(new Request('http://dsh.local/api/dsh-message-translate.stream', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  await collectSse(resConfig)
  assert.equal(observedCalls[1].provider, 'deepseek-official')
  assert.equal(observedCalls[1].model, 'deepseek-chat')

  // 3. Explicit request model overrides Config.
  const resReq = await streamRoute.fetch(new Request('http://dsh.local/api/dsh-message-translate.stream', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'ja', model: 'custom::local-mt' }),
  }))
  await collectSse(resReq)
  assert.equal(observedCalls[2].provider, 'custom')
  assert.equal(observedCalls[2].model, 'local-mt')
})

test('rejects invalid requests, oversized inputs, and missing models with structured status codes', async () => {
  const emptyHost = createFakeHost({ providers: [], modelsByProvider: {} })
  apply(emptyHost.ctx as never)
  const route = emptyHost.routes.get(TRANSLATE_STREAM_PATH)!

  const badJson = await route.fetch(new Request('http://dsh.local/x', { method: 'POST', body: '{' }))
  assert.equal(badJson.status, 400)
  assert.deepEqual(await badJson.json(), { error: { reason: 'invalid-request' } })

  const arrayBody = await route.fetch(new Request('http://dsh.local/x', { method: 'POST', body: '[]' }))
  assert.equal(arrayBody.status, 400)

  const emptyText = await route.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: '   ', target: 'zh-CN' }),
  }))
  assert.equal(emptyText.status, 400)
  assert.deepEqual(await emptyText.json(), { error: { reason: 'empty' } })

  const badTarget = await route.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'en<bad>' }),
  }))
  assert.equal(badTarget.status, 400)
  assert.deepEqual(await badTarget.json(), { error: { reason: 'invalid-request' } })

  const badModel = await route.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'en', model: 42 }),
  }))
  assert.equal(badModel.status, 400)

  const tooLong = await route.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'a'.repeat(MAX_INPUT_CHARS + 1), target: 'en' }),
  }))
  assert.equal(tooLong.status, 413)
  assert.deepEqual(await tooLong.json(), { error: { reason: 'too-long' } })

  const noModel = await route.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'en' }),
  }))
  assert.equal(noModel.status, 503)
  assert.deepEqual(await noModel.json(), { error: { reason: 'no-model' } })
})

test('maps stream errors, empty completions, timeouts, and reader cancellation cleanly', async () => {
  const { ctx: authCtx, routes: authRoutes } = createFakeHost({
    onStream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'unauthorized', code: 'AUTH' } } }
      })()
    },
  })
  apply(authCtx as never)
  const authRes = await authRoutes.get(TRANSLATE_STREAM_PATH)!.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  assert.deepEqual((await collectSse(authRes)).at(-1), { type: 'error', reason: 'auth' })

  const { ctx: emptyCtx, routes: emptyRoutes } = createFakeHost({
    onStream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  })
  apply(emptyCtx as never)
  const emptyRes = await emptyRoutes.get(TRANSLATE_STREAM_PATH)!.fetch(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  assert.deepEqual((await collectSse(emptyRes)).at(-1), { type: 'error', reason: 'empty' })

  // Idle timeout triggers `timeout` SSE error event and aborts upstream LLM signal.
  let upstreamAborted = false
  const timeoutHandlers = createTranslateHandlers({
    llm: {
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ provider: 'p', id: 'm', name: 'M' }],
      async prepareCall(config) {
        return {
          config,
          stream(options) {
            return (async function* () {
              await new Promise<void>((resolve) => {
                options.signal?.addEventListener('abort', () => {
                  upstreamAborted = true
                  resolve()
                }, { once: true })
              })
              yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted', code: 'ABORTED' } } }
            })()
          },
        }
      },
    },
    getAgentDefaultModel: () => undefined,
    getConfig: () => ({ model: '', targetLanguage: 'auto' }),
    idleTimeoutMs: 25,
    timeoutMs: 200,
  })
  const timeoutRes = await timeoutHandlers.stream(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  assert.deepEqual((await collectSse(timeoutRes)).at(-1), { type: 'error', reason: 'timeout' })
  assert.equal(upstreamAborted, true)

  // Cancelling the response reader aborts upstream LLM call immediately.
  let cancelObserved = false
  const cancelHandlers = createTranslateHandlers({
    llm: {
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ provider: 'p', id: 'm', name: 'M' }],
      async prepareCall(config) {
        return {
          config,
          stream(options) {
            return (async function* () {
              yield { type: 'text-delta', text: 'first' }
              if (options.signal?.aborted) {
                cancelObserved = true
                return
              }
              await new Promise<void>((resolve) => {
                options.signal?.addEventListener('abort', () => {
                  cancelObserved = true
                  resolve()
                }, { once: true })
              })
            })()
          },
        }
      },
    },
    getAgentDefaultModel: () => undefined,
    getConfig: () => ({ model: '', targetLanguage: 'auto' }),
    idleTimeoutMs: 5_000,
    timeoutMs: 10_000,
  })
  const cancelRes = await cancelHandlers.stream(new Request('http://dsh.local/x', {
    method: 'POST',
    body: JSON.stringify({ text: 'Hello', target: 'zh-CN' }),
  }))
  const reader = cancelRes.body!.getReader()
  await reader.read()
  await reader.read()
  await reader.cancel()
  assert.equal(cancelObserved, true)
})
