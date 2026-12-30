/**
 * Browser half of `dsh-message-translate`.
 *
 * Adds one Translate icon to the native action row under every user and
 * assistant message, streaming Markdown translations through DSH's configured
 * Host LLM routes, plus a detail-page settings panel under `plugins.bundle.config`.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { mountPluginStyle } from '@miorin/dsh-client-micro-ui/style'
import { DEFAULT_CONFIG, ENTRY_ID, PACKAGE_NAME } from '../lib/protocol.js'
import type { TranslateConfig } from '../lib/protocol.js'
import { labels, namespace } from './labels.js'
import { TranslateSettings } from './settings.js'
import { AssistantTranslateAction, STYLES, UserTranslateSeat } from './ui.js'

/** Services this Client half needs before `apply` runs. */
export const inject = ['slots', 'locale'] satisfies (keyof Context)[]

type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'inject'>

const CONFIG_SLOT = 'plugins.bundle.config'

function normalizeConfig(form: ConfigForm<TranslateConfig> | undefined): TranslateConfig {
  const value = form?.getSnapshot().value
  if (value === undefined) return DEFAULT_CONFIG
  return {
    model: typeof value.model === 'string' ? value.model : DEFAULT_CONFIG.model,
    targetLanguage: typeof value.targetLanguage === 'string' && value.targetLanguage !== ''
      ? value.targetLanguage
      : DEFAULT_CONFIG.targetLanguage,
  }
}

/**
 * Register the stylesheet, locale dictionary, message action seats, and
 * detail-page settings panel (when `configForms` is available).
 */
export function apply(ctx: PluginContext): void {
  ctx.effect(() => ctx.locale.register(namespace, labels), 'dsh-message-translate: locale')

  ctx.effect(() => mountPluginStyle(namespace, STYLES), 'dsh-message-translate: styles')

  let configForm: ConfigForm<TranslateConfig> | undefined
  let currentConfig: TranslateConfig = DEFAULT_CONFIG
  const configListeners = new Set<() => void>()

  const refreshConfig = (): void => {
    const next = normalizeConfig(configForm)
    if (next.model === currentConfig.model && next.targetLanguage === currentConfig.targetLanguage) return
    currentConfig = next
    for (const listener of configListeners) listener()
  }

  const subscribeConfig = (listener: () => void): (() => void) => {
    configListeners.add(listener)
    return () => { configListeners.delete(listener) }
  }
  const getConfig = (): TranslateConfig => currentConfig

  const settingsServices = ['slots', 'locale', 'configForms'] satisfies (keyof Context)[]
  ctx.inject(settingsServices, (scope: Pick<Context, (typeof settingsServices)[number] | 'effect'>) => {
    const form = scope.configForms.get<TranslateConfig>(ENTRY_ID)
    configForm = form
    refreshConfig()
    scope.effect(() => {
      const unsubscribe = form.subscribe(refreshConfig)
      return () => {
        unsubscribe()
        if (configForm === form) {
          configForm = undefined
          refreshConfig()
        }
      }
    }, 'dsh-message-translate: config mirror')

    scope.effect(() =>
      scope.slots.inject(CONFIG_SLOT, () =>
        scope.slots.register({
          name: CONFIG_SLOT,
          key: PACKAGE_NAME,
          locale: namespace,
          inject: () => ({
            form,
            activeLocale: () => scope.locale.getSnapshot().active,
          }),
        }, TranslateSettings)),
    'dsh-message-translate: settings')
  })

  ctx.effect(() => {
    const activeLocale = (): string => ctx.locale.getSnapshot().active
    const slotInject = () => ({ activeLocale, subscribeConfig, getConfig })

    const assistant = ctx.slots.inject('conversation.chat.assistant-actions', () =>
      ctx.slots.register({
        name: 'conversation.chat.assistant-actions',
        id: namespace,
        order: 20,
        locale: namespace,
        inject: slotInject,
      }, AssistantTranslateAction))

    const user = ctx.slots.inject('conversation.chat.user.before', () =>
      ctx.slots.register({
        name: 'conversation.chat.user.before',
        locale: namespace,
        priority: 100,
        select: owner => (owner.kind === 'user' || owner.kind === 'steering' ? true : null),
        inject: slotInject,
      }, UserTranslateSeat))

    return () => {
      assistant()
      user()
    }
  }, 'dsh-message-translate: message actions')
}

/** Test seam for the pure pieces. */
export { __test } from './ui.js'
