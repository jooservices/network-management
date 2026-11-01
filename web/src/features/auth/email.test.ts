import { expect, it } from 'vitest'
import { looksLikeEmail } from './email'

it('accepts ordinary addresses and refuses typing mistakes', () => {
  for (const ok of ['a@b.co', ' jooservices@gmail.com ', 'first.last@sub.example.org'])
    expect(looksLikeEmail(ok)).toBe(true)
  for (const bad of ['', 'plain', '@b.co', 'a@', 'a@b', 'a@b.', 'a@@b.co', 'a b@c.co', 'a@b .co'])
    expect(looksLikeEmail(bad)).toBe(false)
})
