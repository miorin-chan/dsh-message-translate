/**
 * Server-Sent Events (SSE) encoding, validation, and incremental streaming reader
 * shared by the Host translation route and the Client transport.
 */

import { isTranslationFailure } from './protocol.js'
import type { TranslateStreamEvent } from './protocol.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Format one structured event as an SSE data frame. */
export function formatSseEvent(event: TranslateStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`
}

/** Parse and structurally validate one SSE `data:` payload. */
export function parseSseEvent(raw: string): TranslateStreamEvent | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return undefined

  switch (parsed.type) {
    case 'meta':
      if (
        typeof parsed.provider !== 'string'
        || typeof parsed.model !== 'string'
        || typeof parsed.modelName !== 'string'
        || typeof parsed.target !== 'string'
      ) {
        return undefined
      }
      return {
        type: 'meta',
        provider: parsed.provider,
        model: parsed.model,
        modelName: parsed.modelName,
        target: parsed.target,
      }
    case 'delta':
      return typeof parsed.text === 'string'
        ? { type: 'delta', text: parsed.text }
        : undefined
    case 'done':
      return { type: 'done' }
    case 'error':
      if (!isTranslationFailure(parsed.reason)) return undefined
      return typeof parsed.message === 'string'
        ? { type: 'error', reason: parsed.reason, message: parsed.message }
        : { type: 'error', reason: parsed.reason }
    default:
      return undefined
  }
}

export interface SseParser {
  push(chunk: string): void
  finish(): void
}

/** Create an incremental SSE frame parser safe across arbitrary chunk boundaries. */
export function createSseParser(onEvent: (event: TranslateStreamEvent) => void): SseParser {
  let buffer = ''

  const dispatchBlock = (block: string): void => {
    if (block.trim() === '') return
    const dataLines: string[] = []
    for (const line of block.split('\n')) {
      if (line === '' || line.startsWith(':')) continue
      if (line.startsWith('data:')) {
        const value = line.slice(5)
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
      }
    }
    if (dataLines.length === 0) return
    const event = parseSseEvent(dataLines.join('\n'))
    if (event !== undefined) onEvent(event)
  }

  const drain = (): void => {
    let separator = buffer.indexOf('\n\n')
    while (separator >= 0) {
      const block = buffer.slice(0, separator)
      buffer = buffer.slice(separator + 2)
      dispatchBlock(block)
      separator = buffer.indexOf('\n\n')
    }
  }

  return {
    push(chunk: string): void {
      if (chunk === '') return
      buffer += chunk.replace(/\r\n?/g, '\n')
      drain()
    },
    finish(): void {
      if (buffer !== '') {
        dispatchBlock(buffer)
        buffer = ''
      }
    },
  }
}

/** Read a UTF-8 SSE `ReadableStream` until EOF or cancellation. */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: TranslateStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  const parser = createSseParser(onEvent)

  const onAbort = (): void => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    while (true) {
      if (signal?.aborted === true) break
      const { value, done } = await reader.read()
      if (done) break
      if (value !== undefined && value.byteLength > 0) {
        parser.push(decoder.decode(value, { stream: true }))
      }
    }
    const tail = decoder.decode()
    if (tail !== '') parser.push(tail)
    parser.finish()
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}
