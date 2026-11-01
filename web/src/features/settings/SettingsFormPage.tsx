import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { UiIcon } from '@/ui/icons'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import {
  fetchSettings,
  patchSettings,
  settingsKey,
  type SettingItem,
  type SettingsResponse,
  type SettingsSection,
  type SettingValue,
} from './api'
import { useErrorText } from './shared'
import styles from './settings.module.css'
import { draftOf, labelOf, valueOf, validate, type Draft, type Problem } from './validate'

type Drafts = Record<string, Draft>

function isChanged(item: SettingItem, drafts: Drafts): boolean {
  return item.key in drafts && drafts[item.key] !== draftOf(item.value)
}

export function SettingsFormPage() {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const { can } = usePermissions()
  const errorText = useErrorText()
  const canWrite = can('settings.write')
  const query = useQuery({ queryKey: settingsKey, queryFn: fetchSettings })
  const [drafts, setDrafts] = useState<Drafts>({})
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({})
  const [resetting, setResetting] = useState<SettingItem | null>(null)
  const [showInvalid, setShowInvalid] = useState<Set<string>>(new Set())

  const items = query.data?.sections.flatMap((section) => section.items) ?? []
  const dirty = items.some((item) => isChanged(item, drafts))
  const blocker = useBlocker({
    shouldBlockFn: () => dirty,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  })

  const save = useMutation({
    mutationFn: patchSettings,
    onSuccess: (data, values) => {
      queryClient.setQueryData<SettingsResponse>(settingsKey, data)
      void queryClient.invalidateQueries({ queryKey: ['me'] }) // the organisation time zone comes with the session
      setDrafts((current) => {
        const next = { ...current }
        for (const key of Object.keys(values)) delete next[key]
        return next
      })
      setServerErrors((current) => {
        const next = { ...current }
        for (const key of Object.keys(values)) delete next[key]
        return next
      })
    },
  })

  function saveSection(section: SettingsSection) {
    const changed = section.items.filter((item) => isChanged(item, drafts))
    const invalid = changed.filter((item) => validate(item, drafts[item.key] ?? '') !== null)
    if (invalid.length > 0) {
      setShowInvalid((current) => new Set([...current, ...invalid.map((item) => item.key)]))
      return
    }
    const values: Record<string, SettingValue> = {}
    for (const item of changed) values[item.key] = valueOf(item, drafts[item.key] ?? '')
    save.mutate(values, {
      onSuccess: () => pushToast('success', t('form.saved')),
      onError: (error) => {
        if (error instanceof ApiError && error.status === 422 && error.errors.length > 0) {
          const mapped: Record<string, string> = {}
          for (const entry of error.errors) {
            mapped[entry.field.replace(/^values\./, '')] = entry.message
          }
          setServerErrors((current) => ({ ...current, ...mapped }))
          return
        }
        pushToast('error', errorText(error))
      },
    })
  }

  function confirmReset(item: SettingItem) {
    save.mutate(
      { [item.key]: null },
      {
        onSuccess: () => {
          pushToast('success', t('form.resetDone'))
          setShowInvalid((current) => {
            const next = new Set(current)
            next.delete(item.key)
            return next
          })
        },
        onError: (error) => pushToast('error', errorText(error)),
      },
    )
    setResetting(null)
  }

  if (query.isPending) return <LoadingSkeleton rows={6} />
  if (query.isError) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  }
  const sections = query.data.sections.filter((section) => section.items.length > 0)
  if (sections.length === 0) {
    return <EmptyState title={t('form.emptyTitle')} text={t('form.emptyText')} />
  }

  return (
    <div className={styles.sections}>
      {canWrite ? null : (
        <div className={styles.callout} role="status">
          <UiIcon name="lock" size={18} />
          <p>{t('readOnlyHint', { name: 'settings.write' })}</p>
        </div>
      )}
      {sections.map((section) => {
        const sectionDirty = section.items.some((item) => isChanged(item, drafts))
        return (
          <section
            key={section.id}
            className={styles.card}
            aria-labelledby={`section-${section.id}`}
            data-testid={`section-${section.id}`}
          >
            <header className={styles.cardHead}>
              <h2 id={`section-${section.id}`}>{section.title}</h2>
              <span className={styles.unsaved}>
                {sectionDirty ? (
                  <>
                    <UiIcon name="info" size={14} />
                    {t('form.unsaved')}
                  </>
                ) : null}
              </span>
            </header>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                saveSection(section)
              }}
            >
              {section.items.map((item) => (
                <SettingRow
                  key={item.key}
                  item={item}
                  draft={drafts[item.key] ?? draftOf(item.value)}
                  changed={isChanged(item, drafts)}
                  readOnly={!canWrite || !item.editable}
                  serverError={serverErrors[item.key]}
                  showInvalid={showInvalid.has(item.key)}
                  onChange={(next) => {
                    setDrafts((current) => ({ ...current, [item.key]: next }))
                    setServerErrors((current) => {
                      const rest = { ...current }
                      delete rest[item.key]
                      return rest
                    })
                  }}
                  onReset={() => setResetting(item)}
                />
              ))}
              <div className={styles.cardFoot}>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!canWrite || !sectionDirty}
                  loading={save.isPending}
                >
                  {t('form.save')}
                </Button>
                {canWrite ? null : (
                  <span className={styles.muted}>
                    {t('readOnlyHint', { name: 'settings.write' })}
                  </span>
                )}
              </div>
            </form>
          </section>
        )
      })}
      <ConfirmDialog
        open={resetting !== null}
        title={t('form.resetTitle', { name: resetting ? labelOf(resetting.key) : '' })}
        text={t('form.resetText', {
          value: resetting ? displayValue(resetting.default, resetting, t) : '',
        })}
        confirmLabel={t('form.reset')}
        onConfirm={() => resetting && confirmReset(resetting)}
        onClose={() => setResetting(null)}
      />
      <ConfirmDialog
        open={blocker.status === 'blocked'}
        title={t('leave.title')}
        text={t('leave.text')}
        confirmLabel={t('leave.confirm')}
        danger
        onConfirm={() => blocker.proceed?.()}
        onClose={() => blocker.reset?.()}
      />
    </div>
  )
}

type T = ReturnType<typeof useTranslation<'settings'>>['t']

function displayValue(value: SettingValue, item: SettingItem, t: T): string {
  if (typeof value === 'boolean') return value ? t('form.on') : t('form.off')
  return item.unit ? `${value} ${item.unit}` : String(value)
}

function problemText(problem: Problem, t: T): string {
  switch (problem.kind) {
    case 'whole':
      return t('validation.whole')
    case 'range':
      return t('validation.range', { min: problem.min, max: problem.max })
    case 'required':
      return t('validation.required')
    case 'tooLong':
      return t('validation.tooLong')
    default:
      return t('validation.option')
  }
}

function SettingRow({
  item,
  draft,
  changed,
  readOnly,
  serverError,
  showInvalid,
  onChange,
  onReset,
}: {
  item: SettingItem
  draft: Draft
  changed: boolean
  readOnly: boolean
  serverError: string | undefined
  showInvalid: boolean
  onChange: (draft: Draft) => void
  onReset: () => void
}) {
  const { t } = useTranslation('settings')
  const problem = validate(item, draft)
  // Show the problem only while it still exists: an invalid draft that was fixed after a failed Save must clear.
  const shown = problem && (changed || showInvalid) ? problem : null
  const error = serverError ?? (shown ? problemText(shown, t) : undefined)
  const fixed = item.source === 'server'
  const custom = item.source === 'custom'
  const label = labelOf(item.key)
  const range =
    item.type === 'int' && item.min !== undefined && item.max !== undefined
      ? item.unit
        ? t('form.range', { min: item.min, max: item.max, unit: item.unit })
        : t('form.rangeNoUnit', { min: item.min, max: item.max })
      : ''
  const hint = [
    item.description,
    range,
    t('form.defaultValue', { value: displayValue(item.default, item, t) }),
  ]
    .filter(Boolean)
    .join(' ')

  let control
  if (item.type === 'bool') {
    control = (
      <Checkbox
        label={label}
        hint={item.description}
        checked={Boolean(draft)}
        disabled={readOnly}
        onChange={onChange}
      />
    )
  } else if (item.type === 'enum') {
    control = (
      <Field label={label} hint={hint} error={error}>
        <Select
          value={String(draft)}
          disabled={readOnly}
          options={(item.options ?? []).map((option) => ({
            value: option,
            label: t(`option.${option}` as 'option.iso', { defaultValue: option }),
          }))}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    )
  } else {
    control = (
      <Field label={label} hint={hint} error={error}>
        <Input
          type={item.type === 'int' ? 'number' : 'text'}
          inputMode={item.type === 'int' ? 'numeric' : undefined}
          min={item.min}
          max={item.max}
          value={String(draft)}
          disabled={readOnly}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    )
  }

  return (
    <div className={styles.row} data-testid={`setting-${item.key}`}>
      <div className={styles.rowMain}>
        {control}
        {item.type === 'bool' && error ? (
          <div className={styles.err} role="alert">
            {error}
          </div>
        ) : null}
      </div>
      <div className={styles.rowMeta}>
        {fixed ? (
          <span className={styles.badge} title={t('form.serverConfigHelp')}>
            <UiIcon name="lock" size={13} />
            {t('form.serverConfig')}
          </span>
        ) : null}
        {changed || custom ? (
          <span className={styles.badge}>
            <UiIcon name="info" size={13} />
            {t('form.changed')}
          </span>
        ) : null}
        {custom && !readOnly ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={onReset}
            aria-label={`${t('form.reset')}: ${label}`}
          >
            {t('form.reset')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
