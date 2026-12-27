/**
 * Detail-page settings panel (`plugins.bundle.config`) following the workspace
 * knobs style specification: native `KnobsPanel`, `KnobRow`, `Button`, `Menu`,
 * and `StateDot` with `@miorin/dsh-plugin-knobs-ui`.
 */

import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import {
  Button,
  IconChevronDownOutlineRegular,
  IconGlobeOutlineMedium,
  IconLayersOutlineMedium,
  Menu,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  KnobRow,
  KnobsPanel,
  knobsFeedbackKey,
  knobsFeedbackTone,
  useKnobSave,
} from '@miorin/dsh-plugin-knobs-ui'
import {
  DEFAULT_CONFIG,
  ENTRY_ID,
  PACKAGE_NAME,
  TARGET_LANGUAGES,
  formatModelRoute,
  normalizeLanguageCode,
  parseModelRoute,
  secondaryLanguageFor,
  type ModelsCatalogResponse,
  type TranslateConfig,
} from '../lib/protocol.js'
import { fetchAvailableModels } from './api.js'
import type { LabelKey } from './labels.js'

export interface SettingsInjected {
  readonly form: ConfigForm<TranslateConfig>
  readonly activeLocale: () => string
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

const EXTRA_STYLES = `
.dshmt-select-trigger.dshmt-select-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(260px, 100%);
  min-width: 0;
}
.dshmt-select-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dshmt-select-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
`

/** Localized language display name with native fallback. */
export function displayLanguageName(code: string, uiLocale: string, fallback?: string): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code) ?? fallback ?? code
  } catch {
    return fallback ?? code
  }
}

function modelDisplayLabel(
  routeValue: string,
  catalog: ModelsCatalogResponse | null,
  autoLabel: string,
): string {
  if (routeValue === '') return autoLabel
  const parsed = parseModelRoute(routeValue)
  if (parsed === undefined) return routeValue
  const provider = catalog?.providers.find(item => item.id === parsed.provider)
  const found = provider?.models.find(model => model.id === parsed.model)
  return found?.name ?? parsed.model
}

function buildModelMenuItems(
  catalog: ModelsCatalogResponse | null,
  activeModel: string,
  autoLabel: string,
): MenuEntry[] {
  const items: MenuEntry[] = [{ id: '', label: autoLabel }]
  const knownIds = new Set<string>([''])

  for (const provider of catalog?.providers ?? []) {
    items.push({ type: 'separator', id: `sep:${provider.id}` })
    items.push({ type: 'label', id: `label:${provider.id}`, text: provider.name })
    for (const model of provider.models) {
      const id = formatModelRoute(provider.id, model.id)
      knownIds.add(id)
      items.push({ id, label: model.name })
    }
  }

  if (activeModel !== '' && !knownIds.has(activeModel)) {
    const parsed = parseModelRoute(activeModel)
    items.push({ type: 'separator', id: 'sep:current' })
    items.push({ id: activeModel, label: parsed?.model ?? activeModel, disabled: true })
  }

  return items
}

function buildTargetMenuItems(uiLocale: string, autoLabel: string, currentTarget: string): MenuEntry[] {
  const items: MenuEntry[] = [{ id: 'auto', label: autoLabel }]
  items.push({ type: 'separator', id: 'sep:langs' })
  const known = new Set<string>(['auto'])
  for (const lang of TARGET_LANGUAGES) {
    known.add(lang.code)
    const localized = displayLanguageName(lang.code, uiLocale, lang.autonym)
    items.push({ id: lang.code, label: localized })
  }
  if (currentTarget !== '' && !known.has(currentTarget)) {
    items.push({ id: currentTarget, label: displayLanguageName(currentTarget, uiLocale) })
  }
  return items
}

function SettingsFormBody({ form, activeLocale, t }: Omit<SettingsProps, 'view' | 'form'> & SettingsInjected) {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, value, writable } = snapshot
  const uiLocale = activeLocale()

  const [catalog, setCatalog] = useState<ModelsCatalogResponse | null>(null)
  const [modelOpen, setModelOpen] = useState(false)
  const [targetOpen, setTargetOpen] = useState(false)

  const modelId = useId()
  const targetId = useId()

  useEffect(() => {
    const controller = new AbortController()
    void fetchAvailableModels({ signal: controller.signal }).then((loaded) => {
      if (!controller.signal.aborted && loaded !== null) {
        setCatalog(loaded)
      }
    })
    return () => { controller.abort() }
  }, [])

  const saveModel = useKnobSave<string>(next => form.set('model', next))
  const saveTarget = useKnobSave<string>(next => form.set('targetLanguage', next))

  const configuredModel = value?.model ?? DEFAULT_CONFIG.model
  const activeModel = saveModel.pending ?? configuredModel

  const configuredTarget = value?.targetLanguage ?? DEFAULT_CONFIG.targetLanguage
  const normalizedTarget = configuredTarget === '' ? 'auto' : configuredTarget
  const activeTarget = saveTarget.pending ?? normalizedTarget

  const canEdit = status === 'ready' && writable
  const modelBusy = saveModel.pending !== undefined || status === 'loading'
  const targetBusy = saveTarget.pending !== undefined || status === 'loading'

  const modelFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveModel.pending !== undefined,
    failed: saveModel.failed,
  })
  const targetFeedback = knobsFeedbackKey({
    status,
    writable,
    saving: saveTarget.pending !== undefined,
    failed: saveTarget.failed,
  })

  const modelMenuItems = useMemo(
    () => buildModelMenuItems(catalog, activeModel, t('modelAuto')),
    [catalog, activeModel, t],
  )
  const targetMenuItems = useMemo(
    () => buildTargetMenuItems(uiLocale, t('targetAuto'), activeTarget),
    [uiLocale, t, activeTarget],
  )

  const modelLabel = modelDisplayLabel(activeModel, catalog, t('modelAuto'))
  const modelDescription = activeModel === ''
    ? (catalog?.defaultRoute
      ? t('modelHintAuto', { model: catalog.defaultRoute.modelName })
      : t('modelHintNoDefault'))
    : t('modelHintFixed')

  const primaryLanguage = normalizeLanguageCode(uiLocale)
  const secondaryLanguage = secondaryLanguageFor(primaryLanguage)
  const secondaryName = displayLanguageName(secondaryLanguage, uiLocale)
  const targetLabel = activeTarget === 'auto'
    ? t('targetAuto')
    : displayLanguageName(activeTarget, uiLocale)
  const targetDescription = activeTarget === 'auto'
    ? t('targetHintAuto', { secondary: secondaryName })
    : t('targetHintFixed', { language: targetLabel })

  return (
    <KnobsPanel
      scope={PACKAGE_NAME}
      heading={t('settingsTitle')}
      styles={EXTRA_STYLES}
      data-dsh-message-translate-settings=""
    >
      <KnobRow
        aria-busy={modelBusy || undefined}
        icon={<IconLayersOutlineMedium size={16} />}
        title={t('modelLabel')}
        titleFor={modelId}
        indicator={modelBusy && <StateDot state="ongoing" size={12} />}
        description={modelDescription}
        descriptionId={`${modelId}-help`}
        feedback={modelFeedback === undefined
          ? undefined
          : { id: `${modelId}-status`, text: t(modelFeedback), tone: knobsFeedbackTone(modelFeedback) }}
        control={
          <Menu
            open={modelOpen}
            onClose={() => { setModelOpen(false) }}
            portal
            align="end"
            autoFocus
            selectedId={activeModel}
            items={modelMenuItems}
            onSelect={(next) => {
              setModelOpen(false)
              if (!canEdit || next === configuredModel) return
              void saveModel.commit(next)
            }}
            anchor={
              <Button
                id={modelId}
                variant="outline"
                size="sm"
                className="dshmt-select-trigger"
                disabled={!canEdit}
                aria-haspopup="menu"
                aria-expanded={modelOpen}
                aria-describedby={`${modelId}-help${modelFeedback === undefined ? '' : ` ${modelId}-status`}`}
                onClick={() => { setModelOpen(prev => !prev) }}
              >
                <span className="dshmt-select-label">{modelLabel}</span>
                <IconChevronDownOutlineRegular size={12} className="dshmt-select-chevron" aria-hidden="true" />
              </Button>
            }
          />
        }
      />
      <KnobRow
        aria-busy={targetBusy || undefined}
        icon={<IconGlobeOutlineMedium size={16} />}
        title={t('targetLabel')}
        titleFor={targetId}
        indicator={targetBusy && <StateDot state="ongoing" size={12} />}
        description={targetDescription}
        descriptionId={`${targetId}-help`}
        feedback={targetFeedback === undefined
          ? undefined
          : { id: `${targetId}-status`, text: t(targetFeedback), tone: knobsFeedbackTone(targetFeedback) }}
        control={
          <Menu
            open={targetOpen}
            onClose={() => { setTargetOpen(false) }}
            portal
            align="end"
            autoFocus
            selectedId={activeTarget}
            items={targetMenuItems}
            onSelect={(next) => {
              setTargetOpen(false)
              if (!canEdit || next === normalizedTarget) return
              void saveTarget.commit(next)
            }}
            anchor={
              <Button
                id={targetId}
                variant="outline"
                size="sm"
                className="dshmt-select-trigger"
                disabled={!canEdit}
                aria-haspopup="menu"
                aria-expanded={targetOpen}
                aria-describedby={`${targetId}-help${targetFeedback === undefined ? '' : ` ${targetId}-status`}`}
                onClick={() => { setTargetOpen(prev => !prev) }}
              >
                <span className="dshmt-select-label">{targetLabel}</span>
                <IconChevronDownOutlineRegular size={12} className="dshmt-select-chevron" aria-hidden="true" />
              </Button>
            }
          />
        }
      />
    </KnobsPanel>
  )
}

export function TranslateSettings(props: SettingsProps) {
  if (props.view !== 'page') return null
  return (
    <SettingsFormBody
      form={props.form}
      activeLocale={props.activeLocale}
      t={props.t}
    />
  )
}
