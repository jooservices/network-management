/** A light check for typing mistakes: one "@", something on both sides, and a dot in the domain. The server decides the rest. */
export function looksLikeEmail(value: string): boolean {
  const v = value.trim()
  if (v.length === 0 || /\s/.test(v)) return false
  const at = v.indexOf('@')
  if (at < 1 || at !== v.lastIndexOf('@')) return false
  const domain = v.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  return dot > 0 && dot < domain.length - 1
}
