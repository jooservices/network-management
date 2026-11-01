import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { PasswordStrength } from './PasswordStrength'
import { RecoveryCodes } from './RecoveryCodes'
import { qrMatrix } from './qr'
import { TotpQr } from './TotpQr'

it('renders a local authenticator QR with the expected accessible name', () => {
  render(
    <TotpQr uri="otpauth://totp/Network%20Management%3Aowner%40example.test?secret=JBSWY3DPEHPK3PXP" />,
  )
  expect(screen.getByRole('img', { name: 'QR code for the authenticator app' })).toBeInTheDocument()
})

it('builds a fixed-size QR matrix and rejects oversized authenticator URIs', () => {
  const matrix = qrMatrix('otpauth://totp/owner?secret=JBSWY3DPEHPK3PXP')
  expect(matrix).toHaveLength(53)
  expect(
    matrix.every((row) => row.length === 53 && row.every((module) => typeof module === 'boolean')),
  ).toBe(true)
  expect(() => qrMatrix('x'.repeat(231))).toThrow(RangeError)
})

it('announces password strength and lists each recovery code', () => {
  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong']
  const codes = Array.from({ length: 10 }, (_, index) => `code-${index + 1}`)
  const { rerender } = render(
    <PasswordStrength value="short" labels={labels} title="Password strength" />,
  )
  expect(screen.getByText('Password strength: Weak')).toBeInTheDocument()
  rerender(
    <PasswordStrength
      value="LongPasswordWithSymbols!123"
      labels={labels}
      title="Password strength"
    />,
  )
  expect(screen.getByText('Password strength: Strong')).toBeInTheDocument()
  rerender(<RecoveryCodes codes={codes} namespace="account" />)
  expect(screen.getAllByRole('listitem')).toHaveLength(10)
  expect(screen.getByRole('button', { name: 'Copy all' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
})
