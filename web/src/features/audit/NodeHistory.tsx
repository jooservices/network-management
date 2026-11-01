import { useInfiniteQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import styles from '@/features/shared/admin.module.css'
import { fetchNodeHistory, type AuditEntry } from './api'
import { AuditDrawer } from './AuditDrawer'
import { AuditTable } from './AuditTable'
import local from './audit.module.css'

// The History tab of a device. The inventory detail page mounts this with the node id.
export function NodeHistory({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation('audit')
  const [open, setOpen] = useState<AuditEntry | null>(null)
  const query = useInfiniteQuery({
    queryKey: ['node-history', nodeId],
    queryFn: ({ pageParam }) => fetchNodeHistory(nodeId, pageParam),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  })

  if (query.isPending) return <LoadingSkeleton rows={4} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const entries = query.data.pages.flatMap((page) => page.items)
  if (entries.length === 0) {
    return <EmptyState icon="box" title={t('history.empty')} />
  }
  return (
    <div className={styles.stack}>
      <AuditTable entries={entries} onOpen={setOpen} />
      {query.hasNextPage ? (
        <div className={local.more}>
          <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t('loadMore')}
          </Button>
        </div>
      ) : null}
      {open ? <AuditDrawer entry={open} onClose={() => setOpen(null)} /> : null}
    </div>
  )
}
