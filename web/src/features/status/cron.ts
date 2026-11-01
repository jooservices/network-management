// A small 5-field cron reader (minute hour day-of-month month day-of-week) for the "next runs" helper.
// It mirrors the server: lists, ranges, steps, 7 = Sunday, and day-of-month OR day-of-week when both are restricted.

type Field = { any: boolean; set: Set<number> }

function parseField(text: string, min: number, max: number): Field | null {
  const set = new Set<number>()
  let any = false
  for (const part of text.split(',')) {
    const [rangeText, stepText] = part.split('/')
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1 || !rangeText) return null
    let lo = min
    let hi = max
    if (rangeText === '*') {
      if (step === 1) any = true
    } else if (rangeText.includes('-')) {
      const [a, b] = rangeText.split('-').map(Number)
      if (!Number.isInteger(a) || !Number.isInteger(b)) return null
      lo = a as number
      hi = b as number
    } else {
      const v = Number(rangeText)
      if (!Number.isInteger(v)) return null
      lo = v
      hi = stepText === undefined ? v : max
    }
    if (lo < min || hi > max || lo > hi) return null
    for (let v = lo; v <= hi; v += step) set.add(v)
  }
  return { any, set }
}

export type Cron = { min: Field; hour: Field; dom: Field; mon: Field; dow: Field }

export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/)
  if (f.length !== 5) return null
  const min = parseField(f[0]!, 0, 59)
  const hour = parseField(f[1]!, 0, 23)
  const dom = parseField(f[2]!, 1, 31)
  const mon = parseField(f[3]!, 1, 12)
  const dow = parseField(f[4]!, 0, 7)
  if (!min || !hour || !dom || !mon || !dow) return null
  if (dow.set.has(7)) dow.set.add(0)
  return { min, hour, dom, mon, dow }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function wall(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: WEEKDAYS.indexOf(get('weekday')),
  }
}

function matches(c: Cron, date: Date, timeZone: string): boolean {
  const w = wall(date, timeZone)
  if (!c.min.set.has(w.minute) || !c.hour.set.has(w.hour) || !c.mon.set.has(w.month)) return false
  const dom = c.dom.set.has(w.day)
  const dow = c.dow.set.has(w.weekday)
  if (c.dom.any && c.dow.any) return true
  if (c.dom.any) return dow
  if (c.dow.any) return dom
  return dom || dow
}

/** The next `count` moments (up to a year ahead) the schedule fires, read in the given time zone. */
export function nextRuns(expr: string, from: Date, timeZone: string, count = 3): Date[] | null {
  const c = parseCron(expr)
  if (!c) return null
  const out: Date[] = []
  const start = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000)
  const end = start.getTime() + 366 * 86_400_000
  let t = start.getTime()
  while (t < end && out.length < count) {
    const d = new Date(t)
    const w = wall(d, timeZone)
    // skip whole hours that cannot match
    if (!c.hour.set.has(w.hour) || !c.mon.set.has(w.month)) {
      t += (60 - w.minute) * 60_000
      continue
    }
    if (matches(c, d, timeZone)) out.push(d)
    t += 60_000
  }
  return out
}
