import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatSseEvent } from '../lib/sse.js'

/** Capture the module registration the browser module loader would receive. */
let registration
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      registration = entry
    },
  },
}
await import('../client.js')

assert.equal(registration.id, '@miorin/dsh-message-translate')

/** Minimal React and platform modules the bundle factory requires. */
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useCallback: (fn) => fn,
  useEffect: () => {},
  useId: () => 'id-1',
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useRef: (current) => ({ current }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useSyncExternalStore: (subscribe, getSnapshot) => {
    const unsubscribe = subscribe(() => {})
    assert.equal(typeof unsubscribe, 'function')
    unsubscribe()
    return getSnapshot()
  },
}
const jsx = (type, props) => react.createElement(type, props)
const jsxRuntime = { jsx, jsxs: jsx, Fragment: 'fragment' }
const reactDom = { createPortal: (node) => node }
const IconStub = (props) => react.createElement('svg', props)
const primitives = {
  Button: (props) => react.createElement('button', props),
  IconCheckOutlineRegular: IconStub,
  IconChevronDownOutlineRegular: IconStub,
  IconCloseOutlineRegular: IconStub,
  IconCopyOutlineRegular: IconStub,
  IconGlobeOutlineMedium: IconStub,
  IconLayersOutlineMedium: IconStub,
  IconRefreshOutlineRegular: IconStub,
  MarkdownText: (props) => react.createElement('div', { 'data-markdown': props.text }),
  Menu: (props) => react.createElement('div', props, props.anchor),
  StateDot: (props) => react.createElement('span', props),
  TextShimmer: (props) => react.createElement('span', props),
  Tooltip: ({ children }) => children,
  useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
}
const plugin = registration.factory((name) => {
  if (name === 'react') return react
  if (name === 'react/jsx-runtime') return jsxRuntime
  if (name === 'react-dom') return reactDom
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`unexpected require(${name})`)
})

/** A minimal host: recorded effects, locales, slot registry, optional configForms, and document. */
function fakeContext(options: { withConfigForms?: boolean } = {}) {
  const effects: Array<{ label: string; dispose: () => void }> = []
  const locales = new Map<string, Record<string, Record<string, string>>>()
  const slots = new Map<string, { name: string; [key: string]: unknown }>()
  const slotComponents = new Map<string, (props: unknown) => unknown>()
  const styles: Array<{ tag: string; dataset: Record<string, string>; textContent: string; removed: boolean; remove: () => void }> = []
  const document = {
    createElement: (tag: string) => ({
      tag,
      dataset: {} as Record<string, string>,
      textContent: '',
      removed: false,
      remove() { this.removed = true },
    }),
    head: { appendChild: (element: typeof styles[number]) => { styles.push(element) } },
  }
  class FakeConfigForm {
    store = {
      listeners: new Set<() => void>(),
      snapshot: {
        status: 'ready',
        value: { model: '', targetLanguage: 'auto' },
        base: {},
        user: {},
        revision: 1,
        writable: true,
      },
    }
    getSnapshot() {
      return this.store.snapshot
    }
    subscribe(listener: () => void) {
      this.store.listeners.add(listener)
      return () => { this.store.listeners.delete(listener) }
    }
    async set(field: string, value: unknown) {
      this.store.snapshot = {
        ...this.store.snapshot,
        revision: this.store.snapshot.revision + 1,
        value: { ...this.store.snapshot.value, [field]: value },
      }
      for (const listener of this.store.listeners) listener()
      return true
    }
  }
  const form = new FakeConfigForm()
  const ctx: Record<string, unknown> = {
    effect(install: () => () => void, label: string) {
      const dispose = install()
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      getSnapshot: () => ({ active: 'zh-CN', locales: [{ id: 'zh-CN', label: '简体中文' }] }),
      register(namespace: string, labels: Record<string, Record<string, string>>) {
        locales.set(namespace, labels)
        return () => { locales.delete(namespace) }
      },
    },
    slots: {
      inject(name: string, callback: () => () => void) {
        assert.equal(typeof name, 'string')
        return callback()
      },
      register(entryOptions: { name: string }, component: (props: unknown) => unknown) {
        assert.equal(typeof component, 'function')
        slots.set(entryOptions.name, entryOptions)
        slotComponents.set(entryOptions.name, component)
        return () => {
          slots.delete(entryOptions.name)
          slotComponents.delete(entryOptions.name)
        }
      },
    },
    inject(deps: string[], callback: (scope: unknown) => void) {
      if (options.withConfigForms && deps.includes('configForms')) {
        callback({ ...ctx, configForms: { get: () => form } })
      }
    },
  }
  return { ctx, effects, locales, slots, slotComponents, styles, document, form }
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject))
  assert.deepEqual([...plugin.inject].sort(), ['locale', 'slots'])
})

test('registers message actions, optional settings panel, and releases everything on unload', () => {
  const { ctx, effects, locales, slots, slotComponents, styles, document, form } = fakeContext({ withConfigForms: true })
  const previousDocument = globalThis.document
  globalThis.document = document as never
  try {
    plugin.apply(ctx)

    assert.ok(locales.has('dsh-message-translate'), 'locale labels are registered')
    const table = locales.get('dsh-message-translate')!
    assert.equal(Object.keys(table).length, 8)
    for (const locale of Object.values(table)) {
      assert.equal(typeof locale.saving, 'string', 'knobs feedback labels are merged')
      assert.equal(typeof locale.settingsTitle, 'string')
    }
    assert.equal(styles.length, 1, 'one stylesheet is attached')
    assert.ok(slots.has('conversation.chat.assistant-actions'))
    assert.ok(slots.has('conversation.chat.user.before'))
    assert.ok(slots.has('plugins.bundle.config'))

    const assistant = slots.get('conversation.chat.assistant-actions')!
    assert.equal(assistant.id, 'dsh-message-translate')
    assert.equal(assistant.locale, 'dsh-message-translate')

    const user = slots.get('conversation.chat.user.before')!
    assert.equal(user.priority, 100)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'user' }), true)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'steering' }), true)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'assistant' }), null)

    const detachedSnapshot = form.getSnapshot
    assert.throws(() => detachedSnapshot(), /reading 'store'/)
    const detachedSubscribe = form.subscribe
    assert.throws(() => detachedSubscribe(() => {}), /reading 'store'/)

    const configSlot = slots.get('plugins.bundle.config')!
    assert.equal(configSlot.key, '@miorin/dsh-message-translate')
    const Settings = slotComponents.get('plugins.bundle.config')!
    const injected = (configSlot.inject as () => Record<string, unknown>)()
    assert.equal(Settings({ view: 'summary', t: (k: string) => k, ...injected }), null)
    const pageElement = Settings({ view: 'page', t: (k: string) => k, ...injected }) as {
      type: (props: unknown) => unknown
      props: unknown
    }
    assert.equal(typeof pageElement.type, 'function')
    const panelElement = pageElement.type(pageElement.props) as { props: Record<string, unknown> }
    assert.equal(panelElement.props.scope, '@miorin/dsh-message-translate')
    const rows = panelElement.props.children as Array<{
      props: { control: { props: { onSelect: (next: string) => void } } }
    }>
    assert.equal(Array.isArray(rows), true)
    assert.equal(rows.length, 2)
    rows[0].props.control.props.onSelect('deepseek-account::deepseek-chat')
    rows[1].props.control.props.onSelect('ja')
    assert.deepEqual(form.getSnapshot().value, {
      model: 'deepseek-account::deepseek-chat',
      targetLanguage: 'ja',
    })

    for (const effect of effects) effect.dispose()
    assert.equal(locales.size, 0, 'disposing removes the locale namespace')
    assert.equal(slots.size, 0, 'disposing removes all slot entries')
    assert.equal(styles[0].removed, true, 'disposing removes the stylesheet')
  } finally {
    globalThis.document = previousDocument
  }
})

test('streams SSE translation deltas, resolves transport fetch, and handles errors cleanly', async () => {
  const encoder = new TextEncoder()
  const makeSseResponse = (events: unknown[]) => {
    const stream = new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(formatSseEvent(event as never)))
        }
        controller.close()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }

  const { streamTranslation } = plugin.__test
  const deltas: string[] = []
  let seenMeta
  const calls: Array<{ url: string; init: RequestInit }> = []
  const transportWindow = globalThis as { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }
  const previousTransport = transportWindow.__DSH_TRANSPORT__
  transportWindow.__DSH_TRANSPORT__ = {
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return makeSseResponse([
        { type: 'meta', provider: 'deepseek-account', model: 'deepseek-chat', modelName: 'DeepSeek Chat', target: 'zh-CN' },
        { type: 'delta', text: '第一段' },
        { type: 'delta', text: '第二段' },
        { type: 'done' },
      ])
    }) as typeof fetch,
  }
  try {
    const result = await streamTranslation({
      text: 'Hello',
      target: 'zh-CN',
      model: 'deepseek-account::deepseek-chat',
      onMeta(meta) { seenMeta = meta },
      onDelta(_delta, accumulated) { deltas.push(accumulated) },
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/dsh-message-translate.stream')
    assert.equal(calls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      text: 'Hello',
      target: 'zh-CN',
      model: 'deepseek-account::deepseek-chat',
    })
    assert.deepEqual(deltas, ['第一段', '第一段第二段'])
    assert.deepEqual(seenMeta, {
      provider: 'deepseek-account',
      model: 'deepseek-chat',
      modelName: 'DeepSeek Chat',
      target: 'zh-CN',
    })
    assert.deepEqual(result, {
      ok: true,
      text: '第一段第二段',
      meta: {
        provider: 'deepseek-account',
        model: 'deepseek-chat',
        modelName: 'DeepSeek Chat',
        target: 'zh-CN',
      },
    })
  } finally {
    transportWindow.__DSH_TRANSPORT__ = previousTransport
  }

  // Preserves partial output when SSE reports a mid-stream error.
  const partialRes = await streamTranslation({
    text: 'Hello',
    target: 'zh-CN',
    fetchImpl: async () => makeSseResponse([
      { type: 'meta', provider: 'p', model: 'm', modelName: 'M', target: 'zh-CN' },
      { type: 'delta', text: '部分译文' },
      { type: 'error', reason: 'timeout' },
    ]),
  })
  assert.deepEqual(partialRes, {
    ok: false,
    reason: 'timeout',
    partialText: '部分译文',
    meta: { provider: 'p', model: 'm', modelName: 'M', target: 'zh-CN' },
  })

  // HTTP error status mapping and JSON error body.
  assert.deepEqual(await streamTranslation({
    text: 'Hello',
    target: 'zh-CN',
    fetchImpl: async () => new Response(JSON.stringify({ error: { reason: 'no-model' } }), { status: 503 }),
  }), { ok: false, reason: 'no-model' })

  assert.deepEqual(await streamTranslation({
    text: 'Hello',
    target: 'zh-CN',
    fetchImpl: async () => new Response('unauthorized', { status: 401 }),
  }), { ok: false, reason: 'auth' })

  assert.deepEqual(await streamTranslation({
    text: 'Hello',
    target: 'zh-CN',
    fetchImpl: async () => { throw new Error('offline') },
  }), { ok: false, reason: 'network' })

  const controller = new AbortController()
  controller.abort()
  assert.deepEqual(await streamTranslation({
    text: 'Hello',
    target: 'zh-CN',
    signal: controller.signal,
    fetchImpl: async () => { throw new Error('unused') },
  }), { ok: false, reason: 'aborted' })
})

test('fetches model catalog and tolerates failures gracefully', async () => {
  const { fetchAvailableModels } = plugin.__test
  const catalog = await fetchAvailableModels({
    fetchImpl: async () => Response.json({
      defaultRoute: { provider: 'deepseek-account', model: 'deepseek-chat', modelName: 'DeepSeek Chat' },
      providers: [{ id: 'deepseek-account', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
    }),
  })
  assert.deepEqual(catalog, {
    defaultRoute: { provider: 'deepseek-account', model: 'deepseek-chat', modelName: 'DeepSeek Chat' },
    providers: [{ id: 'deepseek-account', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
  })

  assert.equal(await fetchAvailableModels({ fetchImpl: async () => new Response('nope', { status: 500 }) }), null)
  assert.equal(await fetchAvailableModels({ fetchImpl: async () => { throw new Error('offline') } }), null)
})

test('exports pure UI helpers for chat extraction and localized language names', () => {
  const { assistantTextOf, languageName } = plugin.__test
  const cache = { current: null }
  const snapshot = {
    nodes: new Map([
      ['k1', {
        key: 'k1',
        kind: 'assistant-step',
        data: {
          finalNode: { messageId: 'm1' },
          blocks: [{ kind: 'reasoning', text: 'skip' }, { kind: 'text', text: 'Answer' }],
        },
      }],
    ]),
  }
  assert.equal(assistantTextOf(snapshot, 'm1', cache), 'Answer')
  assert.equal(cache.current, 'k1')
  assert.equal(typeof languageName('zh-CN', 'en'), 'string')
  assert.equal(languageName(undefined, 'en'), undefined)
})
