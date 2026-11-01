import { TimeDisplay } from '@/ui/display/TimeDisplay'

/** A time shown in the person's time zone through the shared time component. */
export function StatusTime({
  value,
  mode = 'absolute',
}: {
  value: string
  mode?: 'relative' | 'absolute'
}) {
  return <TimeDisplay value={value} mode={mode} />
}

export function formatSeconds(total: number): string {
  if (total < 60) return `${total} s`
  if (total < 3600) return `${Math.round(total / 60)} min`
  if (total < 86_400) return `${(total / 3600).toFixed(1).replace(/\.0$/, '')} h`
  return `${(total / 86_400).toFixed(1).replace(/\.0$/, '')} d`
}

export const ARROW = '→'
