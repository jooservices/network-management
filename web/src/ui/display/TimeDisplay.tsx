import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useOptionalSession } from '@/app/session'
import { Tooltip } from '@/ui/overlay/Tooltip'
import styles from './display.module.css'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export type RelativeUnit = 'justNow' | 'minutes' | 'hours' | 'days' | 'absolute'

export function relativeUnit(
  value: Date,
  now: Date,
): { unit: 'justNow' | 'absolute' } | { unit: 'minutes' | 'hours' | 'days'; count: number } {
  const delta = now.getTime() - value.getTime()
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (!Number.isFinite(delta) || delta < 0) {
    return { unit: 'absolute' }
  }
  if (delta < minute) {
    return { unit: 'justNow' }
  }
  if (delta < hour) {
    return { unit: 'minutes', count: Math.floor(delta / minute) }
  }
  if (delta < day) {
    return { unit: 'hours', count: Math.floor(delta / hour) }
  }
  if (delta < 30 * day) {
    return { unit: 'days', count: Math.floor(delta / day) }
  }
  return { unit: 'absolute' }
}

export function formatAbsolute(date: Date, timeZone: string): string {
  const zone = safeZone(timeZone)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''
  const monthIndex = MONTHS.findIndex((month) => month === read('month'))
  const month = monthIndex >= 0 ? MONTHS[monthIndex] : read('month')
  return `${read('day')} ${month} ${read('year')}, ${read('hour')}:${read('minute')}`
}

function safeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone }).format(0)
    return timeZone
  } catch {
    return 'UTC'
  }
}

export function chosenTimeZone(
  timeZone: string | null | undefined,
  organisationTimeZone: string,
): string {
  if (timeZone && timeZone.trim().length > 0) {
    return safeZone(timeZone)
  }
  return safeZone(organisationTimeZone)
}

export function TimeDisplay({
  value,
  now,
  timeZone,
  organisationTimeZone,
  mode = 'relative',
}: {
  value: string | number | Date
  now?: string | number | Date
  timeZone?: string | null
  organisationTimeZone?: string
  mode?: 'relative' | 'absolute'
}) {
  const { t } = useTranslation('ui')
  const date = new Date(value)
  const [mountedAt] = useState(() => Date.now())
  const clock = new Date(now ?? mountedAt)
  // Without explicit zones the person's own choice, then the organisation's, then UTC apply everywhere times are shown.
  const me = useOptionalSession()?.me
  if (Number.isNaN(date.getTime())) {
    return null
  }
  const zone = chosenTimeZone(
    timeZone === undefined ? me?.preferences.time_zone : timeZone,
    organisationTimeZone ?? me?.organisation_time_zone ?? 'UTC',
  )
  const local = formatAbsolute(date, zone)
  const utc = formatAbsolute(date, 'UTC')
  const utcText = t('time.utc', { value: utc })
  const tip = zone === 'UTC' ? utcText : `${t('time.zoneLine', { local, zone })}\n${utcText}`
  const relative = relativeUnit(date, clock)
  let visible = local
  if (mode === 'relative') {
    if (relative.unit === 'justNow') {
      visible = t('time.justNow')
    } else if (relative.unit === 'minutes') {
      visible = t('time.minutesAgo', { count: relative.count })
    } else if (relative.unit === 'hours') {
      visible = t('time.hoursAgo', { count: relative.count })
    } else if (relative.unit === 'days') {
      visible = t('time.daysAgo', { count: relative.count })
    } else {
      visible = zone === 'UTC' ? utcText : local
    }
  } else {
    visible = zone === 'UTC' ? utcText : local
  }

  return (
    <Tooltip content={tip}>
      <time
        className={styles.time}
        dateTime={date.toISOString()}
        // The tooltip with the exact time must be reachable by keyboard, so the element takes focus. NOSONAR
        tabIndex={0} // NOSONAR
      >
        {visible}
      </time>
    </Tooltip>
  )
}
