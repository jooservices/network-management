import { useQuery } from '@tanstack/react-query'
import {
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { usePermissions } from '@/app/permissions'
import { Dialog } from '@/ui/overlay/Dialog'
import { Input } from '@/ui/form/Input'
import { Button } from '@/ui/form/Button'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchNodes } from '@/features/inventory/api'
import { subscribeCommands, readCommands } from './registry'
import styles from './palette.module.css'

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation(['inventory', 'ui'])
  const navigate = useNavigate()
  const { can } = usePermissions()
  const commands = useSyncExternalStore(subscribeCommands, readCommands, readCommands)
  const actions = useMemo(() => commands.filter((item) => can(item.permission)), [can, commands])
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const deferredQuery = useDeferredValue(query.trim())
  const nodes = useQuery({
    queryKey: ['command-palette', deferredQuery],
    queryFn: () =>
      fetchNodes(
        {
          q: deferredQuery,
          zone: '',
          type: '',
          status: '',
          tag: '',
          archived: '',
          sort: 'name',
          dir: 'asc',
          view: '',
          cursor: '',
        },
        8,
      ),
    enabled: open && deferredQuery.length >= 2,
  })
  const matchedActions = actions.filter((item) =>
    item.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  )
  const results = [
    ...(nodes.data?.items ?? []).map((node) => ({
      id: node.id,
      label: node.name,
      detail: [node.vendor, node.model, node.primaryIp].filter(Boolean).join(' · '),
      run: () =>
        void navigate({
          to: '/inventory/$nodeId',
          params: { nodeId: node.id },
          search: { tab: 'overview' },
        }),
    })),
    ...matchedActions.map((item) => ({
      id: item.id,
      label: item.label,
      detail: t('palette.actions'),
      run: item.run,
    })),
  ]

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      document.querySelector<HTMLButtonElement>('[data-palette-result]:not(:disabled)')?.focus()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      results[0]?.run()
      if (results.length > 0) onClose()
    }
  }

  function resultKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Escape') {
      onClose()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-palette-result]:not(:disabled)'),
    )
    const current = items.indexOf(event.currentTarget)
    const next = event.key === 'ArrowDown' ? current + 1 : current - 1
    if (next < 0) inputRef.current?.focus()
    else items[next]?.focus()
  }

  return (
    <Dialog open={open} title={t('palette.title')} onClose={onClose} size="md">
      <div className={styles.content}>
        <Input
          data-dialog-autofocus
          ref={inputRef}
          type="search"
          aria-label={t('palette.search')}
          placeholder={t('palette.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={keyDown}
        />
        <p className={styles.hint}>{t('palette.hint')}</p>
        {nodes.isFetching ? <LoadingSkeleton rows={3} /> : null}
        {!nodes.isFetching && results.length === 0 && query.trim().length > 0 ? (
          <p>{t('palette.noResults')}</p>
        ) : null}
        {nodes.data?.items.length ? (
          <section aria-label={t('palette.nodes')}>
            <h3>{t('palette.nodes')}</h3>
            {nodes.data.items.map((node) => (
              <Button
                key={node.id}
                data-palette-result
                className={styles.result}
                onKeyDown={resultKeyDown}
                onClick={() => {
                  void navigate({
                    to: '/inventory/$nodeId',
                    params: { nodeId: node.id },
                    search: { tab: 'overview' },
                  })
                  onClose()
                }}
              >
                <span>{node.name}</span>
                <small>
                  {[node.vendor, node.model, node.primaryIp].filter(Boolean).join(' · ')}
                </small>
              </Button>
            ))}
          </section>
        ) : null}
        {matchedActions.length ? (
          <section aria-label={t('palette.actions')}>
            <h3>{t('palette.actions')}</h3>
            {matchedActions.map((action) => (
              <Button
                key={action.id}
                data-palette-result
                className={styles.result}
                onKeyDown={resultKeyDown}
                onClick={() => {
                  action.run()
                  onClose()
                }}
              >
                <span>{action.label}</span>
              </Button>
            ))}
          </section>
        ) : null}
      </div>
    </Dialog>
  )
}
