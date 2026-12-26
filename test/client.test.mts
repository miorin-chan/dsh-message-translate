import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertEightLocaleParity,
  createTestConfigForm,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'
import { formatSseEvent } from '../lib/sse.js'
import type { TranslateConfig } from '../lib/protocol.js'

const bundle = loadClientBundle(new URL('../client.js', import.meta.url), {
  expectedId: '@miorin/dsh-message-translate',
})
const plugin = bundle.plugin

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject))
  assert.deepEqual([...plugin.inject].sort(), ['locale', 'slots'])
})

test('registers message actions, optional settings panel, and releases everything on unload', async (t) => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const roots = bundle.createRootManager()
  const baseForm = createTestConfigForm<TranslateConfig>({ model: '', targetLanguage: 'auto' })
  // DSH's ConfigForm is a class instance, so guard getSnapshot/subscribe against detached method calls.
  const form = Object.assign(Object.create(null), baseForm, {
    getSnapshot(this: unknown) {
      if (this !== form) throw new TypeError('detached ConfigForm.getSnapshot')
      return baseForm.getSnapshot()
    },
    subscribe(this: unknown, listener: () => void) {
      if (this !== form) throw new TypeError('detached ConfigForm.subscribe')
      return baseForm.subscribe(listener)
    },
  })
  const ctx = createTestContext()
  ctx.configForms.register('dsh-message-translate', form)

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    defaultRoute: { provider: 'deepseek-account', model: 'deepseek-chat', modelName: 'DeepSeek Chat' },
    providers: [{ id: 'deepseek-account', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] }],
  }))

  try {
    plugin.apply(ctx)

    assert.ok(ctx.locale.hasNamespace('dsh-message-translate'), 'locale labels are registered')
    const table = ctx.locale.getNamespace('dsh-message-translate')!
    assertEightLocaleParity(table)
    for (const locale of Object.values(table)) {
      assert.equal(typeof locale.saving, 'string', 'knobs feedback labels are merged')
      assert.equal(typeof locale.settingsTitle, 'string')
    }
    const attachedStyles = () => dom.document.head.querySelectorAll('style[data-plugin="dsh-message-translate"]')
    assert.equal(attachedStyles().length, 1, 'one stylesheet is attached')
    assert.ok(ctx.slots.has('conversation.chat.assistant-actions'))
    assert.ok(ctx.slots.has('conversation.chat.user.before'))
    assert.ok(ctx.slots.has('plugins.bundle.config'))

    const assistant = ctx.slots.require('conversation.chat.assistant-actions').options
    assert.equal(assistant.id, 'dsh-message-translate')
    assert.equal(assistant.locale, 'dsh-message-translate')

    const user = ctx.slots.require('conversation.chat.user.before').options
    assert.equal(user.priority, 100)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'user' }), true)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'steering' }), true)
    assert.equal((user.select as (o: { kind: string }) => unknown)({ kind: 'assistant' }), null)

    const detachedSnapshot = form.getSnapshot
    assert.throws(() => detachedSnapshot(), /detached ConfigForm\.getSnapshot/)
    const detachedSubscribe = form.subscribe
    assert.throws(() => detachedSubscribe(() => {}), /detached ConfigForm\.subscribe/)

    const configSlot = ctx.slots.require('plugins.bundle.config')
    assert.equal(configSlot.options.key, '@miorin/dsh-message-translate')

    const summaryView = await roots.mountSlotAsync(configSlot, {
      locale: ctx.locale,
      ownerProps: { view: 'summary' },
    })
    assert.equal(summaryView.container.childNodes.length, 0)

    const pageView = await roots.mountSlotAsync(configSlot, {
      locale: ctx.locale,
      ownerProps: { view: 'page' },
    })
    await roots.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

    const panel = pageView.container.querySelector('[data-dsh-message-translate-settings]')
    assert.ok(panel, 'settings panel mounts in page view')
    const triggers = [...panel.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    assert.equal(triggers.length, 2)

    await roots.act(async () => { triggers[0].click() })
    const modelItem = [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent?.includes('DeepSeek Chat'))
    assert.ok(modelItem, 'model catalog option renders in menu')
    await roots.act(async () => { modelItem.click() })

    const japaneseName = new Intl.DisplayNames(['zh'], { type: 'language' }).of('ja')!
    await roots.act(async () => { triggers[1].click() })
    const targetItem = [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(item => item.textContent === japaneseName)
    assert.ok(targetItem, 'localized target language option renders in menu')
    await roots.act(async () => { targetItem.click() })

    assert.deepEqual(baseForm.getSnapshot().value, {
      model: 'deepseek-account::deepseek-chat',
      targetLanguage: 'ja',
    })

    await roots.unmountAllAsync()
    await ctx.dispose()
    assert.equal(ctx.locale.namespaceCount, 0, 'disposing removes the locale namespace')
    assert.equal(ctx.slots.size, 0, 'disposing removes all slot entries')
    assert.equal(attachedStyles().length, 0, 'disposing removes the stylesheet')
    ctx.assertClean([baseForm])
  } finally {
    await roots.unmountAllAsync()
    await ctx.dispose()
    dom.restore()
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
