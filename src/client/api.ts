/**
 * Browser transport for the authenticated `/api/dsh-message-translate.*` Host routes.
 */

import {
  TRANSLATE_MODELS_PATH,
  TRANSLATE_STREAM_PATH,
  isTranslationFailure,
} from '../lib/protocol.js'
import type {
  ModelCatalogEntry,
  ModelCatalogProvider,
  ModelsCatalogResponse,
  TranslationFailure,
  TranslationMeta,
} from '../lib/protocol.js'
import { readSseStream } from '../lib/sse.js'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

interface TransportWindow {
  readonly __DSH_TRANSPORT__?: {
    readonly fetch?: FetchLike
  }
}

/** Resolve the authenticated fetch carrier for both Web and Desktop Electron windows. */
export function resolveFetch(override?: FetchLike): FetchLike {
  if (override !== undefined) return override
  const transportFetch = (globalThis as TransportWindow).__DSH_TRANSPORT__?.fetch
  if (typeof transportFetch === 'function') return transportFetch
  return globalThis.fetch.bind(globalThis)
}

export interface StreamTranslationOptions {
  readonly text: string
  readonly target: string
  readonly model?: string
  readonly signal?: AbortSignal
  readonly fetchImpl?: FetchLike
  readonly onMeta?: (meta: TranslationMeta) => void
  readonly onDelta?: (delta: string, accumulated: string) => void
}

export type StreamTranslationResult =
  | { readonly ok: true; readonly text: string; readonly meta?: TranslationMeta }
  | {
    readonly ok: false
    readonly reason: TranslationFailure
    readonly partialText?: string
    readonly meta?: TranslationMeta
  }

function statusToFailure(status: number): TranslationFailure {
  if (status === 401 || status === 403) return 'auth'
  if (status === 402) return 'quota'
  if (status === 413) return 'too-long'
  if (status === 429) return 'rate-limit'
  if (status === 503) return 'no-model'
  if (status === 400) return 'invalid-request'
  return 'provider'
}

/** Stream one message translation from the Host LLM route via SSE. */
export async function streamTranslation(options: StreamTranslationOptions): Promise<StreamTranslationResult> {
  const { text, target, model, signal, fetchImpl, onMeta, onDelta } = options
  const isAborted = (): boolean => signal?.aborted === true
  if (isAborted()) return { ok: false, reason: 'aborted' }

  const send = resolveFetch(fetchImpl)
  let response: Response
  try {
    response = await send(TRANSLATE_STREAM_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({
        text,
        target,
        ...(model !== undefined && model !== '' ? { model } : {}),
      }),
      ...(signal === undefined ? {} : { signal }),
    })
  } catch {
    return isAborted()
      ? { ok: false, reason: 'aborted' }
      : { ok: false, reason: 'network' }
  }

  if (!response.ok) {
    let reason: TranslationFailure | undefined
    try {
      const payload = await response.json() as { error?: { reason?: unknown } }
      if (isTranslationFailure(payload?.error?.reason)) reason = payload.error.reason
    } catch {
      // Fall back to HTTP status classification.
    }
    return { ok: false, reason: reason ?? statusToFailure(response.status) }
  }

  if (response.body === null) {
    return { ok: false, reason: 'parse' }
  }

  let accumulated = ''
  let meta: TranslationMeta | undefined
  let terminal: { readonly kind: 'done' } | { readonly kind: 'error'; readonly reason: TranslationFailure } | undefined

  try {
    await readSseStream(response.body, (event) => {
      switch (event.type) {
        case 'meta':
          meta = {
            provider: event.provider,
            model: event.model,
            modelName: event.modelName,
            target: event.target,
          }
          onMeta?.(meta)
          break
        case 'delta':
          accumulated += event.text
          onDelta?.(event.text, accumulated)
          break
        case 'done':
          terminal = { kind: 'done' }
          break
        case 'error':
          terminal = { kind: 'error', reason: event.reason }
          break
      }
    }, signal)
  } catch {
    const partial = accumulated !== '' ? { partialText: accumulated } : {}
    const metaField = meta !== undefined ? { meta } : {}
    return isAborted()
      ? { ok: false, reason: 'aborted', ...partial, ...metaField }
      : { ok: false, reason: 'network', ...partial, ...metaField }
  }

  const partial = accumulated !== '' ? { partialText: accumulated } : {}
  const metaField = meta !== undefined ? { meta } : {}

  if (isAborted()) {
    return { ok: false, reason: 'aborted', ...partial, ...metaField }
  }
  if (terminal?.kind === 'error') {
    return { ok: false, reason: terminal.reason, ...partial, ...metaField }
  }
  if (terminal?.kind === 'done') {
    if (accumulated === '') return { ok: false, reason: 'empty', ...metaField }
    return { ok: true, text: accumulated, ...metaField }
  }
  if (accumulated !== '') {
    return { ok: true, text: accumulated, ...metaField }
  }
  return { ok: false, reason: 'network', ...metaField }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseCatalogEntries(raw: unknown): ModelCatalogEntry[] {
  if (!Array.isArray(raw)) return []
  const entries: ModelCatalogEntry[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue
    entries.push({
      id: item.id,
      name: item.name,
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
    })
  }
  return entries
}

/** Query available configured models and DSH default route for the settings menu. */
export async function fetchAvailableModels(options: {
  readonly signal?: AbortSignal
  readonly fetchImpl?: FetchLike
} = {}): Promise<ModelsCatalogResponse | null> {
  const send = resolveFetch(options.fetchImpl)
  let response: Response
  try {
    response = await send(TRANSLATE_MODELS_PATH, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch {
    return null
  }
  if (!response.ok) return null

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    return null
  }
  if (!isRecord(payload) || !Array.isArray(payload.providers)) return null

  const providers: ModelCatalogProvider[] = []
  for (const item of payload.providers) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue
    const models = parseCatalogEntries(item.models)
    if (models.length > 0) providers.push({ id: item.id, name: item.name, models })
  }

  let defaultRoute: ModelsCatalogResponse['defaultRoute'] = null
  if (
    isRecord(payload.defaultRoute)
    && typeof payload.defaultRoute.provider === 'string'
    && typeof payload.defaultRoute.model === 'string'
    && typeof payload.defaultRoute.modelName === 'string'
  ) {
    defaultRoute = {
      provider: payload.defaultRoute.provider,
      model: payload.defaultRoute.model,
      modelName: payload.defaultRoute.modelName,
    }
  }

  return { defaultRoute, providers }
}
