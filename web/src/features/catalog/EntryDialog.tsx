import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { fieldMessages, problemCode } from '@/features/shared/fieldErrors'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import {
  categories,
  createCatalogEntry,
  fetchCatalog,
  previewSlug,
  type CatalogEntry,
  type CatalogKind,
} from './api'
import styles from './catalog.module.css'

const split = (value: string) =>
  value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)

// Adds a local vendor, series, model or platform. Also used by the pickers' "Not in list?" action.
export function LocalCatalogEntryDialog({
  kind,
  initialName = '',
  initialVendor = '',
  onClose,
  onCreated,
}: {
  kind: CatalogKind
  initialName?: string
  initialVendor?: string
  onClose: () => void
  onCreated?: (entry: CatalogEntry) => void
}) {
  const { t } = useTranslation('catalog')
  const queryClient = useQueryClient()
  const [name, setName] = useState(initialName)
  const [vendor, setVendor] = useState(initialVendor)
  const [series, setSeries] = useState('')
  const [platform, setPlatform] = useState('')
  const [category, setCategory] = useState('')
  const [formFactor, setFormFactor] = useState('')
  const [sysOids, setSysOids] = useState('')
  const [aliases, setAliases] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})

  const needsVendor = kind === 'series' || kind === 'models'
  const vendors = useQuery({
    queryKey: ['catalog', 'options', 'vendors'],
    queryFn: () => fetchCatalog('vendors', { limit: 500 }),
    enabled: needsVendor || kind === 'platforms',
  })
  const seriesList = useQuery({
    queryKey: ['catalog', 'options', 'series', vendor],
    queryFn: () => fetchCatalog('series', { vendor, limit: 500 }),
    enabled: kind === 'models' && vendor !== '',
  })
  const platforms = useQuery({
    queryKey: ['catalog', 'options', 'platforms'],
    queryFn: () => fetchCatalog('platforms', { limit: 500 }),
    enabled: kind === 'models',
  })

  const mutation = useMutation({
    mutationFn: () =>
      createCatalogEntry(kind, {
        name: name.trim(),
        aliases: split(aliases),
        vendor: vendor || undefined,
        series: series || undefined,
        platform: platform || undefined,
        category: kind === 'models' ? category : undefined,
        form_factor: kind === 'models' ? formFactor.trim() || undefined : undefined,
        sysobjectid_prefixes: kind === 'models' ? split(sysOids) : undefined,
      }),
    onSuccess: (entry) => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] })
      pushToast('ok', t('toast.created', { kind: t(`kind.${kind}`), name: entry.name }))
      onCreated?.(entry)
      onClose()
    },
  })

  const known = t('errors', { returnObjects: true }) as Record<string, string>
  const server = fieldMessages(mutation.error, {})
  const error = (field: string) => local[field] ?? server[field]
  const code = problemCode(mutation.error)
  const formError = mutation.isError
    ? (code && known[code]) ||
      (Object.keys(server).length === 0 ? messageForError(mutation.error) : null) ||
      null
    : null

  function submit(event: FormEvent) {
    event.preventDefault()
    // This dialog can sit inside another form (the node editor); its submit must not reach that form.
    event.stopPropagation()
    const problems: Record<string, string> = {}
    if (!name.trim() || name.trim().length > 120) problems.name = t('errors.name_required')
    if (needsVendor && !vendor) problems.vendor = t('errors.vendor_required')
    if (kind === 'models' && !category) problems.category = t('errors.category_required')
    setLocal(problems)
    if (Object.keys(problems).length > 0) return
    mutation.mutate()
  }

  const options = (items: readonly CatalogEntry[] | undefined, none: string) => [
    { value: '', label: none },
    ...(items ?? []).map((item) => ({ value: item.slug, label: item.name })),
  ]

  return (
    <Dialog
      open
      title={t('dialog.title', { kind: t(`kind.${kind}`) })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('dialog.cancel')}</Button>
          <Button
            variant="primary"
            type="submit"
            form="catalog-entry-form"
            loading={mutation.isPending}
          >
            {t('dialog.save')}
          </Button>
        </>
      }
    >
      <form id="catalog-entry-form" onSubmit={submit} noValidate>
        {formError ? (
          <p role="alert" className={styles.hint}>
            {formError}
          </p>
        ) : null}
        <Field label={t('dialog.name')} error={error('name') ?? error('slug')}>
          <Input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <p className={styles.hint} data-testid="slug-preview">
          {t('dialog.slugPreview', { slug: previewSlug(name) })}
        </p>
        {needsVendor || kind === 'platforms' ? (
          <Field
            label={needsVendor ? t('dialog.vendor') : `${t('dialog.vendor')} (${t('dialog.none')})`}
            error={error('vendor')}
          >
            <Select
              value={vendor}
              options={options(
                vendors.data?.items,
                needsVendor ? t('dialog.choose') : t('dialog.none'),
              )}
              onChange={(e) => {
                setVendor(e.target.value)
                setSeries('')
              }}
            />
          </Field>
        ) : null}
        {kind === 'models' ? (
          <>
            <Field label={t('dialog.series')} error={error('series')}>
              <Select
                value={series}
                disabled={vendor === ''}
                options={options(seriesList.data?.items, t('dialog.none'))}
                onChange={(e) => setSeries(e.target.value)}
              />
            </Field>
            <Field label={t('dialog.category')} error={error('category')}>
              <Select
                value={category}
                options={[
                  { value: '', label: t('dialog.choose') },
                  ...categories.map((c) => ({ value: c, label: t(`categories.${c}`) })),
                ]}
                onChange={(e) => setCategory(e.target.value)}
              />
            </Field>
            <Field label={t('dialog.platform')} error={error('platform')}>
              <Select
                value={platform}
                options={options(platforms.data?.items, t('dialog.none'))}
                onChange={(e) => setPlatform(e.target.value)}
              />
            </Field>
            <Field label={t('dialog.formFactor')} error={error('form_factor')}>
              <Input value={formFactor} onChange={(e) => setFormFactor(e.target.value)} />
            </Field>
            <Field
              label={t('dialog.sysObjectId')}
              hint={t('dialog.sysObjectIdHint')}
              error={error('sysobjectid_prefixes')}
            >
              <Input value={sysOids} onChange={(e) => setSysOids(e.target.value)} />
            </Field>
          </>
        ) : null}
        <Field label={t('dialog.aliases')} hint={t('dialog.aliasesHint')}>
          <Input value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  )
}
