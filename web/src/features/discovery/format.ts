import i18n from '@/i18n'

export function formatWhen(iso: string | null | undefined, timeZone?: string | null): string {
  if (!iso) {
    return i18n.t('discovery:never')
  }
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return i18n.t('discovery:never')
  }
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: timeZone ?? undefined }).format(
      date,
    )
  } catch {
    return new Intl.DateTimeFormat('en-GB', options).format(date)
  }
}

export function timeAgo(iso: string, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return i18n.t('ui:time.justNow')
  if (minutes < 60) return i18n.t('ui:time.minutesAgo', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return i18n.t('ui:time.hoursAgo', { count: hours })
  return i18n.t('ui:time.daysAgo', { count: Math.floor(hours / 24) })
}

export function durationText(seconds: number | undefined | null): string {
  if (seconds == null) return i18n.t('discovery:none')
  if (seconds < 60) return i18n.t('discovery:duration.seconds', { count: seconds })
  return i18n.t('discovery:duration.minutes', {
    minutes: Math.floor(seconds / 60),
    seconds: seconds % 60,
  })
}

// "Every 6 hours", "Every 15 minutes", "Cron 0 2 * * *"
export function scheduleWords(kind: string, everyMinutes?: number, cron?: string): string {
  if (kind === 'cron') {
    return i18n.t('discovery:schedule.cron', { cron: cron ?? '' })
  }
  const minutes = everyMinutes ?? 0
  if (minutes <= 0) return i18n.t('discovery:schedule.manual')
  if (minutes % 1440 === 0) return i18n.t('discovery:schedule.days', { count: minutes / 1440 })
  if (minutes % 60 === 0) return i18n.t('discovery:schedule.hours', { count: minutes / 60 })
  return i18n.t('discovery:schedule.minutes', { count: minutes })
}
