import { describe, expect, it } from 'vitest'
import discovery from '@/i18n/locales/en/discovery.json'
import { hostErrorMessage, isKnownHostError, scanHostErrorCodes } from './errors'
import { scheduleWords } from './format'

describe('host error messages', () => {
  it('has a plain message for every ScanHostErrorCode', () => {
    for (const code of scanHostErrorCodes) {
      const message = (discovery.hostErrors as Record<string, string>)[code]
      expect(message, code).toBeTruthy()
      expect(hostErrorMessage(code)).toEqual({ text: message, known: true })
    }
  })

  it('covers every code of the enum in the locale file', () => {
    const localeCodes = Object.keys(discovery.hostErrors).filter(
      (key) => key !== 'unknown' && key !== 'details',
    )
    expect(localeCodes.sort()).toEqual([...scanHostErrorCodes].sort())
  })

  it('falls back for unknown codes', () => {
    expect(isKnownHostError('mystery')).toBe(false)
    expect(hostErrorMessage('mystery')).toEqual({
      text: 'Something went wrong with this host',
      known: false,
    })
  })

  it('uses the texts of JOONETM-413 for the five main codes', () => {
    expect(hostErrorMessage('snmp_timeout').text).toMatch(/did not answer SNMP/)
    expect(hostErrorMessage('snmp_auth').text).toMatch(/rejected the SNMP credentials/)
    expect(hostErrorMessage('no_profile_in_scope').text).toMatch(/No credential profile applies/)
    expect(hostErrorMessage('icmp_unprivileged').text).toMatch(/Ping needs extra rights/)
    expect(hostErrorMessage('tcp_refused').text).toMatch(/refused the connection/)
  })
})

describe('schedule in words', () => {
  it('turns minutes into plain words', () => {
    expect(scheduleWords('interval', 360)).toBe('Every 6 hours')
    expect(scheduleWords('interval', 60)).toBe('Every hour')
    expect(scheduleWords('interval', 15)).toBe('Every 15 minutes')
    expect(scheduleWords('interval', 1440)).toBe('Every day')
    expect(scheduleWords('cron', undefined, '0 2 * * *')).toBe('Cron 0 2 * * *')
    expect(scheduleWords('interval', 0)).toBe('Manual only')
  })
})
