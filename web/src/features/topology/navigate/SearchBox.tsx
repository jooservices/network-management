import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useState, type KeyboardEvent, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import { messageForError } from '@/ui/errors/messages'
import { searchNodes, type SearchHit } from '../api'
import styles from '../topology.module.css'

export function SearchBox({
  inputRef,
  onPick,
}: {
  inputRef: Ref<HTMLInputElement>
  onPick: (hit: SearchHit) => void
}) {
  const { t } = useTranslation('topology')
  const listId = useId()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [text])

  const search = useQuery({
    queryKey: ['topology', 'search', query],
    queryFn: () => searchNodes(query),
    enabled: query.length > 0,
    retry: false,
  })
  const hits = search.data ?? []
  const showList = open && text.trim().length > 0
  const settling = text.trim() !== query

  function pick(hit: SearchHit) {
    setOpen(false)
    setText('')
    setQuery('')
    onPick(hit)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((index) => Math.min(hits.length - 1, index + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => Math.max(0, index - 1))
    } else if (event.key === 'Enter') {
      const hit = hits[active]
      if (showList && hit) {
        event.preventDefault()
        pick(hit)
      }
    } else if (event.key === 'Escape' && text) {
      event.preventDefault()
      event.stopPropagation()
      setText('')
      setQuery('')
      setOpen(false)
    }
  }

  let body
  if (search.isError) {
    body = (
      <div className={styles.searchState} role="alert">
        <span>{messageForError(search.error) ?? t('search.error')}</span>
        <Button size="sm" onClick={() => void search.refetch()}>
          {t('retry')}
        </Button>
      </div>
    )
  } else if (settling || search.isFetching) {
    body = (
      <div className={styles.searchState} role="status">
        {t('search.searching')}
      </div>
    )
  } else if (hits.length === 0) {
    body = (
      <div className={styles.searchState} role="status">
        {t('search.empty', { q: query })}
      </div>
    )
  } else {
    body = (
      <ul id={listId} role="listbox" aria-label={t('search.results')} className={styles.results}>
        {hits.map((hit, index) => (
          <li
            key={hit.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            className={styles.result}
            data-active={index === active || undefined}
            onMouseDown={(event) => {
              event.preventDefault()
              pick(hit)
            }}
          >
            <strong>{hit.name}</strong>
            <span>{hit.ips?.[0]?.ip ?? hit.zone}</span>
          </li>
        ))}
      </ul>
    )
  }

  const activeId =
    showList && hits[active] && !search.isFetching ? `${listId}-${active}` : undefined
  return (
    <div className={styles.search}>
      <UiIcon name="scan" size={16} />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        className={styles.searchInput}
        aria-label={t('search.label')}
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-autocomplete="list"
        placeholder={t('search.placeholder')}
        value={text}
        autoComplete="off"
        onChange={(event) => {
          setText(event.target.value)
          setOpen(true)
          setActive(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {showList ? <div className={styles.popover}>{body}</div> : null}
    </div>
  )
}
