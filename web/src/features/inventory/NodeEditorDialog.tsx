import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { ApiError, api } from '@/api/client'
import { pushToast } from '@/ui/errors/toast'
import { ProvenanceIcon, type ProvenanceKind } from '@/ui/display/ProvenanceIcon'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Switch } from '@/ui/form/Switch'
import { Textarea } from '@/ui/form/Textarea'
import { Dialog } from '@/ui/overlay/Dialog'
import type {
  CatalogModelIdentity,
  InventoryNode,
  NodePage,
  NodeService,
  NodeTypeDefinition,
  VersionedNode,
} from './api'
import {
  fetchNodeTypes,
  fetchZones,
  nodeTypesKey,
  normalizeNode,
  toNodeInput,
  versionEtag,
  zonesKey,
} from './api'
import type { NodeType as UiNodeType } from '@/ui/display/NodeTypeIcon'
import styles from './inventory.module.css'
import { CatalogIdentityPicker } from './CatalogIdentityPicker'
import { NodeFieldMeta } from './NodeFieldMeta'
import { MarkdownPreview } from './MarkdownPreview'

type FormState = {
  name: string
  type: string
  zone: string
  ips: string
  vendor: string
  model: string
  platform: string
  serial: string
  mac: string
  tags: string
  services: string
  notes: string
  identityLocked: boolean
  customFields: Record<string, string>
  catalogIdentityId: string | null
  fieldLocks: Record<string, boolean>
}

export type NodeProposal = Partial<FormState>

const typeIds: UiNodeType[] = [
  'router',
  'switch',
  'nas',
  'server',
  'hypervisor',
  'vm',
  'ap',
  'ups',
  'printer',
  'workstation',
  'other',
]

function emptyForm(): FormState {
  return {
    name: '',
    type: 'other',
    zone: '',
    ips: '',
    vendor: '',
    model: '',
    platform: '',
    serial: '',
    mac: '',
    tags: '',
    services: '',
    notes: '',
    identityLocked: false,
    customFields: {},
    catalogIdentityId: null,
    fieldLocks: {},
  }
}

function formFromNode(node?: InventoryNode): FormState {
  if (!node) return emptyForm()
  return {
    name: node.name,
    type: node.type,
    zone: node.zone,
    ips: node.ips.join(', '),
    vendor: node.vendor,
    model: node.model,
    platform: node.platform,
    serial: node.serial,
    mac: node.mac,
    tags: node.tags.join(', '),
    services: node.services.map((item) => String(item.port)).join(', '),
    notes: node.notes,
    identityLocked: node.identityLocked,
    customFields: { ...node.customFields },
    catalogIdentityId: node.catalogIdentityId ?? null,
    fieldLocks: { ...node.fieldLocks },
  }
}

function formFromProposal(node: InventoryNode | undefined, proposal?: NodeProposal): FormState {
  const base = formFromNode(node)
  return {
    ...base,
    ...proposal,
    customFields: { ...base.customFields, ...proposal?.customFields },
    fieldLocks: { ...base.fieldLocks, ...proposal?.fieldLocks },
  }
}

function list(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function servicesFrom(value: string, current: NodeService[]): NodeService[] {
  return list(value)
    .map((portText) => {
      const port = Number(portText)
      const existing = current.find((item) => item.port === port)
      return existing ?? { port, protocol: 'tcp', name: 'TCP service', state: 'open' as const }
    })
    .filter((item) => Number.isInteger(item.port) && item.port > 0 && item.port <= 65535)
}

function provenanceKind(source: string): ProvenanceKind {
  if (source === 'discovery') return 'discovered'
  if (source === 'hypervisor') return 'hypervisor'
  if (source === 'import' || source === 'catalog') return 'imported'
  return 'manual'
}

export function NodeEditorDialog({
  open,
  node,
  etag,
  proposal,
  onClose,
  onReload,
  onSaved,
  onEditedFields,
  canAddCatalogEntry = false,
}: {
  open: boolean
  node?: InventoryNode
  etag?: string
  proposal?: NodeProposal
  onClose: () => void
  onReload?: () => void
  onSaved?: (node: InventoryNode, result: VersionedNode) => void
  onEditedFields?: (fields: string[]) => void
  canAddCatalogEntry?: boolean
}) {
  const { t } = useTranslation(['inventory', 'ui', 'errors'])
  const queryClient = useQueryClient()
  const [form, setForm] = useState<FormState>(() => formFromProposal(node, proposal))
  const [nameError, setNameError] = useState('')
  const [duplicateNodeId, setDuplicateNodeId] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [conflict, setConflict] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const editedFields = useRef(new Set<string>())
  const nodeTypeQuery = useQuery({ queryKey: nodeTypesKey, queryFn: fetchNodeTypes, enabled: open })
  const zonesQuery = useQuery({ queryKey: zonesKey, queryFn: fetchZones, enabled: open })
  const definitions = nodeTypeQuery.data?.items ?? []
  const selectedType = definitions.find((item) => item.id === form.type)
  const customFields = useMemo(() => selectedType?.fields ?? [], [selectedType])

  const save = useMutation({
    mutationFn: async () => {
      const ips = list(form.ips)
      const payload: Partial<InventoryNode> = {
        name: form.name.trim(),
        type: form.type,
        zone: form.zone.trim() || t('form.unassigned'),
        ips,
        primaryIp: ips[0] ?? null,
        vendor: form.vendor.trim(),
        model: form.model.trim(),
        platform: form.platform.trim(),
        serial: form.serial.trim(),
        mac: form.mac.trim(),
        tags: list(form.tags),
        services: servicesFrom(form.services, node?.services ?? []),
        notes: form.notes,
        identityLocked: form.identityLocked,
        customFields: form.customFields,
        catalogIdentityId: form.catalogIdentityId,
        fieldLocks: form.fieldLocks,
      }
      const path = node ? `/api/v1/nodes/${encodeURIComponent(node.id)}` : '/api/v1/nodes'
      const fieldTypes = Object.fromEntries(customFields.map((field) => [field.id, field.type]))
      const response = await api.requestWithMetadata<InventoryNode>(path, {
        method: node ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(node && etag ? { 'If-Match': etag } : {}),
        },
        body: JSON.stringify(toNodeInput(payload, node, fieldTypes)),
      })
      const saved = normalizeNode(response.data)
      return { node: saved, etag: response.headers.get('ETag') ?? versionEtag(saved) }
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['inventory'] })
      pushToast('ok', node ? t('form.saved') : t('form.created'))
      onSaved?.(result.node, result)
      onClose()
    },
    onError: async (error) => {
      if (error instanceof ApiError && (error.status === 412 || error.status === 428)) {
        setConflict(true)
        setFormError('')
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        setNameError(error.detail ?? t('form.saveFailed'))
        try {
          const matches = await api.request<NodePage>(
            `/api/v1/nodes?q=${encodeURIComponent(form.name.trim())}&limit=5`,
          )
          setDuplicateNodeId(
            matches.items.find(
              (item) => item.name.toLocaleLowerCase() === form.name.trim().toLocaleLowerCase(),
            )?.id ?? null,
          )
        } catch {
          setDuplicateNodeId(null)
        }
        return
      }
      if (error instanceof ApiError && error.status === 422) {
        const validation = error.errors?.[0]
        // The server names the field ("name", "ips[1]", "custom.poe_budget_w"); an index points at one item of a list.
        const rawField = (validation?.field ?? 'name')
          .replace(/^custom\./, '')
          .replace(/^interfaces\[\d+\].*$/, 'mac')
          .replace(/^services\[\d+\].*$/, 'services')
          .replace(/\[\d+\]$/, '')
        const field = rawField === 'primaryIp' || rawField === 'primary_ip' ? 'ips' : rawField
        const message = validation?.message ?? error.detail ?? t('form.validationFailed')
        if (field === 'name') setNameError(message)
        else setFieldErrors((current) => ({ ...current, [field]: message }))
        return
      }
      setFormError(
        error instanceof ApiError && error.status === 403
          ? t('errors:forbiddenBody')
          : t('form.saveFailed'),
      )
    },
  })

  function markEdited(field: string) {
    editedFields.current.add(field)
    onEditedFields?.([...editedFields.current])
  }

  function update<K extends keyof FormState>(
    key: K,
    value: FormState[K],
    editedField: string = String(key),
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldErrors((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
    if (key === 'name') {
      setNameError('')
      setDuplicateNodeId(null)
    }
    markEdited(editedField)
  }

  function selectCatalogIdentity(identity: CatalogModelIdentity | null) {
    setForm((current) =>
      identity
        ? {
            ...current,
            catalogIdentityId: identity.id,
            vendor: identity.vendor,
            model: identity.model,
            platform: identity.platform,
          }
        : { ...current, catalogIdentityId: null },
    )
    if (identity) {
      markEdited('vendor')
      markEdited('model')
      markEdited('platform')
      markEdited('catalogIdentityId')
    } else {
      markEdited('catalogIdentityId')
    }
  }

  function updateFieldLock(field: string, locked: boolean) {
    update('fieldLocks', { ...form.fieldLocks, [field]: locked }, `fieldLocks.${field}`)
  }

  function formLabel(label: string, field: string) {
    const proposed = field.startsWith('customFields.')
      ? proposal?.customFields?.[field.slice('customFields.'.length)] !== undefined
      : proposal?.[field as keyof FormState] !== undefined
    return (
      <span className={styles.fieldLabel}>
        {label}
        {proposed ? <span className={styles.suggestionBadge}>{t('form.suggested')}</span> : null}
      </span>
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNameError('')
    setFormError('')
    if (!form.name.trim()) {
      setNameError(t('form.required'))
      return
    }
    save.mutate()
  }

  const zoneOptions = [
    ...new Set(
      [
        t('form.unassigned'),
        ...(zonesQuery.data?.items ?? []).map((zone) => zone.name),
        form.zone,
      ].filter(Boolean),
    ),
  ].map((name) => ({ value: name, label: name }))
  const passwordWarning = /(?:password|secret|token)\s*[:=]\s*\S+/i.test(form.notes)

  return (
    <Dialog
      open={open}
      size="lg"
      title={node ? t('form.editTitle', { name: node.name }) : t('form.addTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('actions.cancel')}</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => formRef.current?.requestSubmit()}
          >
            {node ? t('actions.save') : t('actions.create')}
          </Button>
        </>
      }
    >
      <form ref={formRef} onSubmit={submit} noValidate>
        {conflict ? (
          <div className={styles.conflict} role="alert">
            <p>{t('detail.conflict')}</p>
            <Button onClick={onReload ?? onClose}>{t('actions.reload')}</Button>
          </div>
        ) : null}
        {formError ? (
          <div className={styles.conflict} role="alert">
            {formError}
          </div>
        ) : null}
        <div className={styles.formGrid}>
          <div>
            <Field label={formLabel(t('form.name'), 'name')} error={nameError}>
              <Input
                data-dialog-autofocus
                value={form.name}
                onChange={(event) => update('name', event.target.value)}
                required
              />
            </Field>
            {duplicateNodeId ? (
              <Link
                className={styles.tableLink}
                to="/inventory/$nodeId"
                params={{ nodeId: duplicateNodeId }}
                search={{ tab: 'overview' }}
              >
                {t('form.openDuplicate', { name: form.name.trim() })}
              </Link>
            ) : null}
          </div>
          <Field label={formLabel(t('form.type'), 'type')} error={fieldErrors.type}>
            <Select
              value={form.type}
              options={typeIds.map((id) => ({
                value: id,
                label: t(`ui:nodeType.${id}` as `ui:nodeType.${UiNodeType}`),
              }))}
              onChange={(event) => update('type', event.target.value)}
            />
          </Field>
          <Field label={formLabel(t('form.zone'), 'zone')} error={fieldErrors.zone}>
            <Select
              value={form.zone || t('form.unassigned')}
              options={zoneOptions}
              onChange={(event) => update('zone', event.target.value)}
            />
          </Field>
          <Field
            label={formLabel(t('form.ip'), 'ips')}
            hint={t('form.ipHint')}
            error={fieldErrors.ips}
          >
            <Input value={form.ips} onChange={(event) => update('ips', event.target.value)} />
          </Field>
          <div className={styles.full}>
            <Field
              label={formLabel(t('form.catalogIdentity'), 'catalogIdentityId')}
              hint={t('form.catalogIdentityHint')}
            >
              <CatalogIdentityPicker
                value={form.catalogIdentityId}
                currentLabel={[form.vendor, form.model].filter(Boolean).join(' ')}
                canAddEntry={canAddCatalogEntry}
                onSelect={selectCatalogIdentity}
              />
            </Field>
          </div>
          <Field label={formLabel(t('form.vendor'), 'vendor')} error={fieldErrors.vendor}>
            <div className={styles.fieldStack}>
              <Input
                value={form.vendor}
                onChange={(event) => update('vendor', event.target.value)}
              />
              <NodeFieldMeta
                node={node}
                field="vendor"
                label={t('form.vendor')}
                locked={form.fieldLocks.vendor ?? false}
                onLockChange={(locked) => updateFieldLock('vendor', locked)}
              />
            </div>
          </Field>
          <Field label={formLabel(t('form.model'), 'model')} error={fieldErrors.model}>
            <div className={styles.fieldStack}>
              <Input value={form.model} onChange={(event) => update('model', event.target.value)} />
              <NodeFieldMeta
                node={node}
                field="model"
                label={t('form.model')}
                locked={form.fieldLocks.model ?? false}
                onLockChange={(locked) => updateFieldLock('model', locked)}
              />
            </div>
          </Field>
          <Field label={formLabel(t('form.platform'), 'platform')} error={fieldErrors.platform}>
            <div className={styles.fieldStack}>
              <Input
                value={form.platform}
                onChange={(event) => update('platform', event.target.value)}
              />
              <NodeFieldMeta
                node={node}
                field="platform"
                label={t('form.platform')}
                locked={form.fieldLocks.platform ?? false}
                onLockChange={(locked) => updateFieldLock('platform', locked)}
              />
            </div>
          </Field>
          <Field label={formLabel(t('form.serial'), 'serial')} error={fieldErrors.serial}>
            <div className={styles.fieldStack}>
              <Input
                value={form.serial}
                onChange={(event) => update('serial', event.target.value)}
              />
              <NodeFieldMeta
                node={node}
                field="serial"
                label={t('form.serial')}
                locked={form.fieldLocks.serial ?? false}
                onLockChange={(locked) => updateFieldLock('serial', locked)}
              />
            </div>
          </Field>
          <Field label={formLabel(t('form.mac'), 'mac')} error={fieldErrors.mac}>
            <div className={styles.fieldStack}>
              <Input value={form.mac} onChange={(event) => update('mac', event.target.value)} />
              <NodeFieldMeta
                node={node}
                field="mac"
                label={t('form.mac')}
                locked={form.fieldLocks.mac ?? false}
                onLockChange={(locked) => updateFieldLock('mac', locked)}
              />
            </div>
          </Field>
          <Field
            label={formLabel(t('form.tags'), 'tags')}
            hint={t('form.tagsHint')}
            error={fieldErrors.tags}
          >
            <Input value={form.tags} onChange={(event) => update('tags', event.target.value)} />
          </Field>
          <Field
            label={formLabel(t('form.services'), 'services')}
            hint={t('form.servicesHint')}
            error={fieldErrors.services}
          >
            <Input
              value={form.services}
              onChange={(event) => update('services', event.target.value)}
            />
          </Field>
          <div className={styles.full}>
            <Switch
              label={t('form.identityLock')}
              checked={form.identityLocked}
              onChange={(value) => update('identityLocked', value)}
            />
          </div>
          {node ? (
            <div className={styles.full}>
              <span>{t('detail.identitySource')}</span>
              <span
                title={t('form.provenanceTooltip', {
                  source: t(`ui:provenance.${provenanceKind(node.identitySource)}`),
                  time: node.lastDiscovery ?? node.lastSeen,
                })}
              >
                <ProvenanceIcon kind={provenanceKind(node.identitySource)} />
              </span>
            </div>
          ) : null}
          {customFields.map((field) => (
            <DynamicField
              key={`${form.type}-${field.id}`}
              field={field}
              label={formLabel(field.label, `customFields.${field.id}`)}
              value={form.customFields[field.id] ?? ''}
              error={fieldErrors[field.id]}
              node={node}
              locked={form.fieldLocks[field.id] ?? false}
              onLockChange={(locked) => updateFieldLock(field.id, locked)}
              onChange={(value) => {
                setFieldErrors((current) => {
                  const next = { ...current }
                  delete next[field.id]
                  return next
                })
                update('customFields', { ...form.customFields, [field.id]: value }, field.id)
              }}
            />
          ))}
          <div className={styles.full}>
            <Field label={formLabel(t('form.notes'), 'notes')}>
              <Textarea
                value={form.notes}
                onChange={(event) => update('notes', event.target.value)}
              />
            </Field>
            {passwordWarning ? (
              <div className={styles.callout}>{t('form.passwordWarning')}</div>
            ) : null}
            <details>
              <summary>{t('form.preview')}</summary>
              <MarkdownPreview source={form.notes} emptyText={t('form.emptyPreview')} />
            </details>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

function DynamicField({
  field,
  label,
  value,
  error,
  node,
  locked,
  onLockChange,
  onChange,
}: {
  field: NodeTypeDefinition['fields'][number]
  label: ReactNode
  value: string
  error?: string
  node?: InventoryNode
  locked: boolean
  onLockChange: (locked: boolean) => void
  onChange: (value: string) => void
}) {
  const control =
    field.type === 'select' ? (
      <Select
        value={value}
        options={(field.options ?? []).map((option) => ({ value: option, label: option }))}
        onChange={(event) => onChange(event.target.value)}
      />
    ) : (
      <Input
        type={field.type === 'number' ? 'number' : 'text'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    )
  return (
    <Field label={label} error={error}>
      <div className={styles.fieldStack}>
        {control}
        <NodeFieldMeta
          node={node}
          field={field.id}
          label={field.label}
          locked={locked}
          onLockChange={onLockChange}
        />
      </div>
    </Field>
  )
}
