import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { NodeTypeIcon } from '@/ui/display/NodeTypeIcon'
import { ProvenanceIcon } from '@/ui/display/ProvenanceIcon'
import { StatusBadge, statusNames } from '@/ui/display/StatusBadge'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Button } from '@/ui/form/Button'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { NoPermission } from '@/ui/state/NoPermission'
import { VaultLockedBanner } from '@/ui/state/VaultLockedBanner'
import { DataTable, type Column } from '@/ui/table/DataTable'
import { useUrlFilters } from '@/ui/table/urlFilters'
import styles from './gallery.module.css'
import { galleryDevices, galleryNow, inventoryFilterKeys, type GalleryDevice } from './devices'

const sampleError = new ApiError(
  500,
  { code: 'internal_error', detail: 'stack trace should stay hidden' },
  'req-inventory',
)

export function InventoryGallery() {
  const { t } = useTranslation('ui')
  const { filters, setFilter, clear } = useUrlFilters(inventoryFilterKeys)
  const [showMany, setShowMany] = useState(false)
  const rows = galleryDevices.filter((device) => {
    const needle = filters.q.trim().toLowerCase()
    const matchesQuery =
      needle.length === 0 ||
      device.name.toLowerCase().includes(needle) ||
      device.address.includes(needle)
    const matchesStatus = filters.status === '' || device.status === filters.status
    return matchesQuery && matchesStatus
  })
  const filtering = filters.q !== '' || filters.status !== ''
  const tableState =
    rows.length === 0 && filtering ? 'filtered' : rows.length === 0 ? 'empty' : 'ready'

  const columns = useMemo<readonly Column<GalleryDevice>[]>(
    () => [
      {
        id: 'name',
        header: t('device.name'),
        sortValue: (row) => row.name,
        cell: (row) => row.name,
      },
      {
        id: 'type',
        header: t('gallery.fields'),
        sortValue: (row) => row.type,
        cell: (row) => <NodeTypeIcon type={row.type} />,
      },
      {
        id: 'status',
        header: t('gallery.badges'),
        sortValue: (row) => row.status,
        cell: (row) => <StatusBadge status={row.status} flags={row.flags} />,
      },
      {
        id: 'address',
        header: t('gallery.copyValue'),
        sortValue: (row) => row.address,
        cell: (row) => row.address,
      },
      {
        id: 'zone',
        header: t('device.zone'),
        sortValue: (row) => row.zone,
        cell: (row) => row.zone,
      },
      {
        id: 'seen',
        header: t('gallery.times'),
        sortValue: (row) => row.seen,
        cell: (row) => (
          <TimeDisplay
            value={row.seen}
            now={galleryNow}
            timeZone={null}
            organisationTimeZone="UTC"
          />
        ),
      },
      {
        id: 'provenance',
        header: t('provenance.manual'),
        sortValue: (row) => row.provenance,
        cell: (row) => <ProvenanceIcon kind={row.provenance} />,
      },
    ],
    [t],
  )

  const many = useMemo(
    () =>
      showMany
        ? Array.from({ length: 10_000 }, (_, index) => ({
            id: `bulk-${index}`,
            name: `device-${index}`,
          }))
        : [],
    [showMany],
  )

  return (
    <article className={styles.page} data-testid="ui-inventory">
      <h1>{t('gallery.inventoryTitle')}</h1>
      <p className={styles.intro}>{t('gallery.inventoryIntro')}</p>
      <p className={styles.links}>
        <Link to="/_ui">{t('gallery.componentsLink')}</Link>
      </p>
      <div className={styles.filters}>
        <Field label={t('gallery.search')}>
          <Input
            value={filters.q}
            placeholder={t('gallery.searchPlaceholder')}
            autoComplete="off"
            onChange={(event) => setFilter('q', event.target.value)}
          />
        </Field>
        <Field label={t('gallery.statusFilter')}>
          <Select
            value={filters.status}
            onChange={(event) => setFilter('status', event.target.value)}
            options={[
              { value: '', label: t('gallery.anyStatus') },
              ...statusNames.map((status) => ({
                value: status,
                label: t(
                  status === 'online'
                    ? 'status.online'
                    : status === 'degraded'
                      ? 'status.degraded'
                      : status === 'offline'
                        ? 'status.offline'
                        : status === 'unknown'
                          ? 'status.unknown'
                          : 'status.maintenance',
                ),
              })),
            ]}
          />
        </Field>
      </div>
      <div data-testid="inventory-table">
        <DataTable
          tableId="inventory"
          caption={t('gallery.tableCaption')}
          columns={columns}
          rows={rows}
          getRowId={(row) => row.id}
          rowLabel={(row) => row.name}
          state={tableState}
          onClearFilters={clear}
          paging={{
            kind: 'offset',
            offset: 0,
            limit: Math.max(rows.length, 1),
            total: rows.length,
            onOffsetChange: () => undefined,
          }}
        />
      </div>

      <section className={styles.section}>
        <h2>{t('gallery.states')}</h2>
        <div className={styles.stack}>
          <LoadingSkeleton rows={3} />
          <EmptyState title={t('table.emptyTitle')} text={t('table.emptyText')} />
          <EmptyState
            title={t('table.filteredTitle')}
            text={t('table.filteredText')}
            action={<Button onClick={clear}>{t('table.clearFilters')}</Button>}
          />
          <ErrorState error={sampleError} onRetry={() => undefined} />
          <NoPermission permission={t('gallery.permissionName')} />
          <VaultLockedBanner />
          <div className={styles.badges}>
            {statusNames.map((status) => (
              <StatusBadge
                key={status}
                status={status}
                flags={
                  status === 'degraded' ? ['flapping'] : status === 'offline' ? ['unreachable'] : []
                }
              />
            ))}
          </div>
        </div>
      </section>

      <section className={styles.section}>
        <h2>{t('gallery.perfTitle')}</h2>
        <Button onClick={() => setShowMany(true)}>{t('table.perf')}</Button>
        {showMany ? (
          <DataTable
            tableId="inventory-perf"
            caption={t('table.perf')}
            persistColumns={false}
            columns={[
              {
                id: 'name',
                header: t('device.name'),
                sortValue: (row) => row.name,
                cell: (row) => row.name,
              },
            ]}
            rows={many}
            getRowId={(row) => row.id}
            rowLabel={(row) => row.name}
          />
        ) : null}
      </section>
    </article>
  )
}
