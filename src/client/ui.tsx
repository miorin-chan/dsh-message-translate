/**
 * Client UI: one Translate icon in each message's native action row and an
 * inline Markdown translation card directly below that row.
 *
 * DSH-internal shape (verified against 0.2.2-rc.5):
 * - `[data-chat-node-key]` wraps one Chat node and owns the user action row.
 * - The user action row is `[data-clock="start"]`; its first direct button is Copy.
 * - The assistant action row is `[data-clock="end"]`.
 * Missing markers leave the page as shipped instead of throwing.
 */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode, Ref, RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  Button,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconRefreshOutlineRegular,
  MarkdownText,
  Menu,
  StateDot,
  TextShimmer,
  Tooltip,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels, MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import {
  TARGET_LANGUAGES,
  extractAssistantText,
  extractUserText,
  resolveTargetLanguage,
} from '../lib/protocol.js'
import type { TranslateConfig, TranslationFailure, TranslationMeta } from '../lib/protocol.js'
import { fetchAvailableModels, streamTranslation } from './api.js'
import type { LabelKey, namespace } from './labels.js'

/** Shared visual constants; theme tokens keep the plugin inside the host skin. */
export const STYLES = `
.dshmt-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dshmt-action svg {
  width: calc(15px + var(--dsh-content-font-delta, 0px));
  height: calc(15px + var(--dsh-content-font-delta, 0px));
}
.dshmt-action[data-clock='end'] svg {
  width: calc(17px + var(--dsh-content-font-delta, 0px));
  height: calc(17px + var(--dsh-content-font-delta, 0px));
}
.dshmt-action[data-open] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) {
  .dshmt-action:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.dshmt-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dshmt-host {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
}
.dshmt-host-user {
  display: flex;
  justify-content: flex-end;
}
.dshmt-host-user > .dshmt-card {
  width: fit-content;
  max-width: min(calc(var(--dsh-chat-content-width, 748px) * 0.82), 100%);
}
.dshmt-card {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  margin: 2px 0 4px;
  padding: 10px 12px;
  border: .5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: 1.6;
}
.dshmt-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
}
.dshmt-lang-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  margin: -3px 0 -3px -6px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
@media (hover: hover) {
  .dshmt-lang-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dshmt-lang-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dshmt-lang-btn svg {
  width: 12px;
  height: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.dshmt-model {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
}
.dshmt-head-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: -4px -6px -4px 0;
}
.dshmt-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (hover: hover) {
  .dshmt-icon-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dshmt-icon-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dshmt-icon-btn svg {
  width: 14px;
  height: 14px;
}
.dshmt-loading {
  color: var(--dsw-alias-label-secondary);
}
.dshmt-markdown {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.dshmt-markdown > :first-child {
  margin-top: 0;
}
.dshmt-markdown > :last-child {
  margin-bottom: 0;
}
.dshmt-markdown pre,
.dshmt-markdown .tableScroll {
  max-width: 100%;
  overflow-x: auto;
}
.dshmt-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  color: var(--dsw-alias-label-secondary);
}
.dshmt-error-msg {
  display: flex;
  flex: 1;
  align-items: flex-start;
  gap: 8px;
  min-width: 160px;
}
.dshmt-dot {
  flex: none;
  margin-top: 5px;
}
.dshmt-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
`

export interface TranslationSettings {
  readonly active: string
  readonly config: TranslateConfig
}

export interface TranslationInjected {
  readonly activeLocale: () => string
  readonly subscribeConfig: (listener: () => void) => () => void
  readonly getConfig: () => TranslateConfig
}

type Locale = PropsLocale<typeof namespace>

type TranslationStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly target: string; readonly meta?: TranslationMeta }
  | { readonly kind: 'streaming'; readonly target: string; readonly text: string; readonly meta?: TranslationMeta }
  | { readonly kind: 'done'; readonly target: string; readonly text: string; readonly meta?: TranslationMeta }
  | { readonly kind: 'error'; readonly target: string; readonly reason: TranslationFailure; readonly partialText?: string; readonly meta?: TranslationMeta }

interface CachedTranslation {
  readonly text: string
  readonly meta?: TranslationMeta
}

interface TranslationControl {
  readonly open: boolean
  readonly target: string
  readonly status: TranslationStatus
  readonly toggle: () => void
  readonly selectTarget: (target: string) => void
  readonly retranslate: () => void
  readonly retry: () => void
  readonly close: () => void
}

/** Display name for a BCP 47 language code in the active host UI locale. */
function languageName(code: string | undefined, locale: string): string | undefined {
  if (code === undefined || code === '') return undefined
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

function failureText(t: Locale['t'], reason: TranslationFailure): string {
  switch (reason) {
    case 'no-model': return t('failedNoModel')
    case 'auth': return t('failedAuth')
    case 'quota': return t('failedQuota')
    case 'rate-limit': return t('failedRateLimit')
    case 'too-long': return t('failedTooLong')
    case 'timeout': return t('failedTimeout')
    case 'network': return t('failedNetwork')
    case 'provider': return t('failedProvider')
    case 'empty': return t('failedEmpty')
    default: return t('failedOther')
  }
}

function cacheKeyOf(target: string, model: string): string {
  return `${target}\0${model}`
}

/** Request lifecycle, per-target memory cache, and streaming updates for one message. */
function useTranslation(text: string, settings: TranslationSettings): TranslationControl {
  const [open, setOpen] = useState(false)
  const [selectedTarget, setSelectedTarget] = useState<string | undefined>(undefined)
  const [status, setStatus] = useState<TranslationStatus>({ kind: 'idle' })

  const abortRef = useRef<AbortController | null>(null)
  const cacheRef = useRef<Map<string, CachedTranslation>>(new Map())
  const textRef = useRef(text)
  const localeRef = useRef(settings.active)
  const targetConfigRef = useRef(settings.config.targetLanguage)
  const modelConfigRef = useRef(settings.config.model)

  const defaultTarget = useMemo(
    () => resolveTargetLanguage(text, settings.active, settings.config.targetLanguage),
    [text, settings.active, settings.config.targetLanguage],
  )
  const activeTarget = selectedTarget ?? defaultTarget

  useEffect(() => () => { abortRef.current?.abort() }, [])

  useEffect(() => {
    const textChanged = textRef.current !== text
    const localeChanged = localeRef.current !== settings.active
    const targetConfigChanged = targetConfigRef.current !== settings.config.targetLanguage
    const modelConfigChanged = modelConfigRef.current !== settings.config.model

    if (!textChanged && !localeChanged && !targetConfigChanged && !modelConfigChanged) return

    textRef.current = text
    localeRef.current = settings.active
    targetConfigRef.current = settings.config.targetLanguage
    modelConfigRef.current = settings.config.model

    abortRef.current?.abort()
    if (textChanged || modelConfigChanged) cacheRef.current.clear()
    setSelectedTarget(undefined)
    setStatus({ kind: 'idle' })
    setOpen(false)
  }, [text, settings.active, settings.config.targetLanguage, settings.config.model])

  const run = (target: string, bypassCache: boolean): void => {
    const key = cacheKeyOf(target, settings.config.model)
    if (!bypassCache) {
      const cached = cacheRef.current.get(key)
      if (cached !== undefined) {
        abortRef.current?.abort()
        setStatus({
          kind: 'done',
          target,
          text: cached.text,
          ...(cached.meta === undefined ? {} : { meta: cached.meta }),
        })
        return
      }
    }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    let latestMeta: TranslationMeta | undefined
    setStatus({ kind: 'loading', target })

    void streamTranslation({
      text,
      target,
      model: settings.config.model,
      signal: controller.signal,
      onMeta(meta) {
        if (controller.signal.aborted) return
        latestMeta = meta
        setStatus(current => (
          current.kind === 'loading' || current.kind === 'streaming'
            ? { ...current, meta }
            : current
        ))
      },
      onDelta(_delta, accumulated) {
        if (controller.signal.aborted) return
        setStatus({
          kind: 'streaming',
          target,
          text: accumulated,
          ...(latestMeta === undefined ? {} : { meta: latestMeta }),
        })
      },
    }).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) {
        const meta = result.meta ?? latestMeta
        cacheRef.current.set(key, {
          text: result.text,
          ...(meta === undefined ? {} : { meta }),
        })
        setStatus({
          kind: 'done',
          target,
          text: result.text,
          ...(meta === undefined ? {} : { meta }),
        })
      } else if (result.reason !== 'aborted') {
        const meta = result.meta ?? latestMeta
        setStatus({
          kind: 'error',
          target,
          reason: result.reason,
          ...(result.partialText === undefined ? {} : { partialText: result.partialText }),
          ...(meta === undefined ? {} : { meta }),
        })
      }
    })
  }

  const close = (): void => {
    abortRef.current?.abort()
    setStatus(current => (
      current.kind === 'loading' || current.kind === 'streaming' ? { kind: 'idle' } : current
    ))
    setOpen(false)
  }

  const toggle = (): void => {
    if (open) {
      close()
      return
    }
    setOpen(true)
    if (status.kind !== 'done' && status.kind !== 'loading' && status.kind !== 'streaming') {
      run(activeTarget, false)
    }
  }

  const selectTarget = (nextTarget: string): void => {
    setSelectedTarget(nextTarget)
    setOpen(true)
    run(nextTarget, false)
  }

  const retranslate = (): void => {
    setOpen(true)
    run(activeTarget, true)
  }

  const retry = (): void => {
    setOpen(true)
    run(activeTarget, true)
  }

  return {
    open,
    target: activeTarget,
    status,
    toggle,
    selectTarget,
    retranslate,
    retry,
    close,
  }
}

function TranslateGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5.5 1.75V3.5" />
      <path d="M1.75 3.5H9.25" />
      <path d="M7.4 3.5C6.8 6.5 4.8 8.6 2 9.75" />
      <path d="M3.6 5.1C4.5 7 6.1 8.5 8.2 9.5" />
      <path d="M8.75 14.25L11.5 7.25L14.25 14.25" />
      <path d="M9.6 12.1H13.4" />
    </svg>
  )
}

/**
 * Translation reads the message and never writes to its Session, so the archive viewer leaves the button and card
 * usable. Contract: ARCHIVE_SAFE in @miorin/dsh-session-list/archive (workspace packages/dsh-session-list).
 */
const archiveSafe = { 'data-archive-safe': '' }

function TranslateButton({ t, open, busy, clock, cardId, buttonRef, onClick }: {
  readonly t: Locale['t']
  readonly open: boolean
  readonly busy: boolean
  readonly clock: 'start' | 'end'
  readonly cardId: string
  readonly buttonRef: Ref<HTMLButtonElement>
  readonly onClick: () => void
}): ReactNode {
  const label = open ? t('close') : t('translate')
  return (
    <Tooltip label={label} side="bottom">
      <button
        ref={buttonRef}
        type="button"
        className="dshmt-action"
        {...archiveSafe}
        data-clock={clock}
        data-open={open || undefined}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? cardId : undefined}
        aria-busy={busy || undefined}
        onClick={onClick}
      >
        <TranslateGlyph />
      </button>
    </Tooltip>
  )
}

function TranslationCard({
  t,
  id,
  target,
  status,
  activeLocale,
  onSelectTarget,
  onRetranslate,
  onClose,
  onRetry,
}: {
  readonly t: Locale['t']
  readonly id: string
  readonly target: string
  readonly status: TranslationStatus
  readonly activeLocale: string
  readonly onSelectTarget: (target: string) => void
  readonly onRetranslate: () => void
  readonly onClose: () => void
  readonly onRetry: () => void
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const copyText = status.kind === 'done' ? status.text : ''
  const { copied, onCopy } = useClipboardCopy(copyText)

  // Stable reference per locale revision keeps MarkdownText's incremental streaming cache intact.
  const mdLabels = useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t('codeCopy'),
      copiedLabel: t('codeCopied'),
      toolbarLabels: {
        codeLabel: t('codeBlockTitle'),
        wrapLabel: t('codeWrap'),
        unwrapLabel: t('codeUnwrap'),
      },
    },
    footnotes: t('footnotes'),
  }), [t])

  const targetLabel = languageName(target, activeLocale) ?? target
  const languageItems = useMemo<MenuEntry[]>(() => {
    const known = new Set<string>()
    const entries: MenuEntry[] = TARGET_LANGUAGES.map((lang) => {
      known.add(lang.code)
      return { id: lang.code, label: languageName(lang.code, activeLocale) ?? lang.autonym }
    })
    if (!known.has(target)) {
      entries.unshift({ id: target, label: targetLabel })
    }
    return entries
  }, [activeLocale, target, targetLabel])

  const modelName = status.kind !== 'idle' && 'meta' in status ? status.meta?.modelName : undefined
  const bodyText = status.kind === 'streaming' || status.kind === 'done'
    ? status.text
    : status.kind === 'error'
      ? (status.partialText ?? '')
      : ''
  const isWaiting = status.kind === 'loading'
  const isStreaming = status.kind === 'streaming'
  const isDone = status.kind === 'done'
  const statusAnnouncement = isWaiting
    ? t('translating')
    : isDone
      ? t('toTarget', { language: targetLabel })
      : ''

  return (
    <div className="dshmt-card" id={id} data-state={status.kind} data-dshmt-card="" {...archiveSafe}>
      <div className="dshmt-head">
        <Menu
          open={menuOpen}
          onClose={() => { setMenuOpen(false) }}
          portal
          align="start"
          compact
          autoFocus
          selectedId={target}
          items={languageItems}
          onSelect={(next) => {
            setMenuOpen(false)
            if (next !== target || status.kind === 'error') onSelectTarget(next)
          }}
          anchor={
            <button
              type="button"
              className="dshmt-lang-btn"
              aria-label={t('targetMenu')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => { setMenuOpen(prev => !prev) }}
            >
              <span>{t('toTarget', { language: targetLabel })}</span>
              <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
            </button>
          }
        />
        <span className="dshmt-model" title={modelName}>
          {modelName ?? ''}
        </span>
        <div className="dshmt-head-actions">
          {isDone && copyText !== '' && (
            <Tooltip label={copied ? t('copied') : t('copy')} side="bottom" align="end">
              <button
                type="button"
                className="dshmt-icon-btn"
                aria-label={copied ? t('copied') : t('copy')}
                onClick={onCopy}
              >
                {copied ? <IconCheckOutlineRegular /> : <IconCopyOutlineRegular />}
              </button>
            </Tooltip>
          )}
          {isDone && (
            <Tooltip label={t('retranslate')} side="bottom" align="end">
              <button
                type="button"
                className="dshmt-icon-btn"
                aria-label={t('retranslate')}
                onClick={onRetranslate}
              >
                <IconRefreshOutlineRegular />
              </button>
            </Tooltip>
          )}
          <Tooltip label={t('close')} side="bottom" align="end">
            <button
              type="button"
              className="dshmt-icon-btn"
              aria-label={t('close')}
              onClick={onClose}
            >
              <IconCloseOutlineRegular />
            </button>
          </Tooltip>
        </div>
      </div>

      {statusAnnouncement !== '' && (
        <span className="dshmt-sr" role="status" aria-live="polite" aria-atomic="true">
          {statusAnnouncement}
        </span>
      )}

      {isWaiting && (
        <div className="dshmt-loading">
          <TextShimmer active>{t('translating')}</TextShimmer>
        </div>
      )}

      {bodyText !== '' && (
        <div className="dshmt-markdown">
          <MarkdownText
            text={bodyText}
            streaming={isStreaming}
            labels={mdLabels}
            variant="compact"
          />
        </div>
      )}

      {status.kind === 'error' && (
        <div className="dshmt-error">
          <div className="dshmt-error-msg" role="status" aria-live="polite" aria-atomic="true">
            <StateDot state="error" className="dshmt-dot" />
            <span>{failureText(t, status.reason)}</span>
          </div>
          <Button size="sm" variant="outline" onClick={onRetry}>{t('retry')}</Button>
        </div>
      )}
    </div>
  )
}

/** Create the card seat after the message's action row. */
function useCardHost(anchor: () => HTMLElement | null): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const row = anchor()
    if (row === null) return
    const element = document.createElement('div')
    element.className = 'dshmt-host dshmt-host-assistant'
    row.after(element)
    setHost(element)
    return () => {
      element.remove()
      setHost(null)
    }
  }, [anchor])
  return host
}

function useSettings(
  activeLocale: () => string,
  subscribeConfig: (listener: () => void) => () => void,
  getConfig: () => TranslateConfig,
): TranslationSettings {
  const active = activeLocale()
  const config = useSyncExternalStore(subscribeConfig, getConfig)
  return useMemo(() => ({ active, config }), [active, config])
}

export function AssistantTranslateAction(
  props: PropsRuntime<'conversation.chat.assistant-actions'> & Locale & TranslationInjected,
): ReactNode {
  const { messageId, useChat, t, activeLocale, subscribeConfig, getConfig } = props
  const settings = useSettings(activeLocale, subscribeConfig, getConfig)
  const cachedNodeKey = useRef<string | null>(null)
  const text = useChat(chat => assistantTextOf(chat, messageId, cachedNodeKey))
  if (text === '') return null
  return <AssistantSeat text={text} settings={settings} t={t} />
}

function isAssistantStepNode(node: ChatConversationViewNode): node is ChatNode<'assistant-step'> {
  return node.kind === 'assistant-step'
}

function isUserMessageNode(node: ChatConversationViewNode | undefined): node is ChatNode<'user' | 'steering'> {
  return node !== undefined && (node.kind === 'user' || node.kind === 'steering')
}

function assistantTextOf(
  snapshot: ChatSnapshot,
  messageId: MessageId,
  cachedNodeKey: { current: string | null },
): string {
  const knownKey = cachedNodeKey.current
  if (knownKey !== null) {
    const cached = snapshot.nodes.get(knownKey)
    if (cached !== undefined && isAssistantStepNode(cached) && cached.data.finalNode?.messageId === messageId) {
      return extractAssistantText(cached.data.blocks)
    }
  }
  for (const node of snapshot.nodes.values()) {
    if (!isAssistantStepNode(node)) continue
    if (node.data.finalNode?.messageId !== messageId) continue
    cachedNodeKey.current = node.key
    return extractAssistantText(node.data.blocks)
  }
  return ''
}

function AssistantSeat({ text, settings, t }: {
  readonly text: string
  readonly settings: TranslationSettings
  readonly t: Locale['t']
}): ReactNode {
  const buttonRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const control = useTranslation(text, settings)
  const cardId = useId()
  const retryRequested = useRef(false)
  const anchor = useRef(() => buttonRef.current?.closest<HTMLElement>('[data-clock="end"]') ?? null)
  const host = useCardHost(anchor.current)

  useEffect(() => {
    if (!retryRequested.current || !control.open || control.status.kind !== 'done') return
    retryRequested.current = false
    triggerRef.current?.focus()
  }, [control.open, control.status])

  const close = (): void => {
    control.close()
    triggerRef.current?.focus()
  }
  const retry = (): void => {
    retryRequested.current = true
    control.retry()
  }

  return (
    <>
      <span ref={buttonRef} style={{ display: 'contents' }}>
        <TranslateButton
          t={t}
          open={control.open}
          busy={control.status.kind === 'loading' || control.status.kind === 'streaming'}
          clock="end"
          cardId={cardId}
          buttonRef={triggerRef}
          onClick={control.toggle}
        />
      </span>
      {control.open && host !== null && createPortal(
        <TranslationCard
          t={t}
          id={cardId}
          target={control.target}
          status={control.status}
          activeLocale={settings.active}
          onSelectTarget={control.selectTarget}
          onRetranslate={control.retranslate}
          onClose={close}
          onRetry={retry}
        />,
        host,
      )}
    </>
  )
}

export function UserTranslateSeat(
  props: PropsRuntime<'conversation.chat.user.before'> & Locale & TranslationInjected,
): ReactNode {
  const { useChat, t, activeLocale, subscribeConfig, getConfig } = props
  const settings = useSettings(activeLocale, subscribeConfig, getConfig)
  const marker = useRef<HTMLSpanElement>(null)
  const [nodeKey, setNodeKey] = useState<string | null>(null)

  useLayoutEffect(() => {
    const key = marker.current?.closest('[data-chat-node-key]')?.getAttribute('data-chat-node-key') ?? null
    setNodeKey(previous => (previous === key ? previous : key))
  }, [])

  const node = useChat(chat => (nodeKey === null ? undefined : chat.nodes.get(nodeKey)))
  const text = isUserMessageNode(node) ? extractUserText(node.data.content) : ''

  return (
    <>
      <span hidden ref={marker} />
      {text !== '' && <UserSeat key={nodeKey} marker={marker} text={text} settings={settings} t={t} />}
    </>
  )
}

function UserSeat({ marker, text, settings, t }: {
  readonly marker: RefObject<HTMLSpanElement | null>
  readonly text: string
  readonly settings: TranslationSettings
  readonly t: Locale['t']
}): ReactNode {
  const [seats, setSeats] = useState<{ readonly button: HTMLElement; readonly card: HTMLElement } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const control = useTranslation(text, settings)
  const cardId = useId()
  const retryRequested = useRef(false)

  useLayoutEffect(() => {
    const row = marker.current?.closest('[data-chat-node-key]')?.querySelector<HTMLElement>('[data-clock="start"]')
    if (row === null || row === undefined) return
    // DSH 0.2.2-rc.5: MessageIconActions renders the user Copy button first.
    const copy = row.querySelector<HTMLButtonElement>(':scope > button')
    const buttonHost = document.createElement('span')
    buttonHost.style.display = 'contents'
    if (copy === null) row.append(buttonHost)
    else copy.after(buttonHost)
    const cardHost = document.createElement('div')
    cardHost.className = 'dshmt-host dshmt-host-user'
    row.after(cardHost)
    setSeats({ button: buttonHost, card: cardHost })
    return () => {
      buttonHost.remove()
      cardHost.remove()
      setSeats(null)
    }
  }, [marker])

  useEffect(() => {
    if (!retryRequested.current || !control.open || control.status.kind !== 'done') return
    retryRequested.current = false
    triggerRef.current?.focus()
  }, [control.open, control.status])

  const close = (): void => {
    control.close()
    triggerRef.current?.focus()
  }
  const retry = (): void => {
    retryRequested.current = true
    control.retry()
  }

  if (seats === null) return null
  return (
    <>
      {createPortal(
        <TranslateButton
          t={t}
          open={control.open}
          busy={control.status.kind === 'loading' || control.status.kind === 'streaming'}
          clock="start"
          cardId={cardId}
          buttonRef={triggerRef}
          onClick={control.toggle}
        />,
        seats.button,
      )}
      {control.open && createPortal(
        <TranslationCard
          t={t}
          id={cardId}
          target={control.target}
          status={control.status}
          activeLocale={settings.active}
          onSelectTarget={control.selectTarget}
          onRetranslate={control.retranslate}
          onClose={close}
          onRetry={retry}
        />,
        seats.card,
      )}
    </>
  )
}

/** Test seam for the pure pieces; the bundle's UI is exercised in the real page. */
export const __test = {
  assistantTextOf,
  fetchAvailableModels,
  languageName,
  streamTranslation,
}
