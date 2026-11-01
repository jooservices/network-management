import { useTranslation } from 'react-i18next'
import type { UiIconName } from '@/ui/icons'
import type { RunState } from '../api'
import { Pill, type Tone } from '../shared'

const view: Record<RunState, { tone: Tone; icon: UiIconName }> = {
  queued: { tone: 'info', icon: 'info' },
  running: { tone: 'info', icon: 'refresh' },
  succeeded: { tone: 'ok', icon: 'check' },
  failed: { tone: 'bad', icon: 'alert' },
  cancelled: { tone: 'muted', icon: 'x' },
  interrupted: { tone: 'warn', icon: 'alert' },
}

export function RunStatePill({ state }: { state: RunState }) {
  const { t } = useTranslation('discovery')
  const entry = view[state] ?? view.failed
  return (
    <Pill tone={entry.tone} icon={entry.icon}>
      {t(`runs.state.${state}`)}
    </Pill>
  )
}
