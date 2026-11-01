import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useMemo, useState, type PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'
import type { Me } from '@/api/me'
import { SessionProvider, type SessionState } from '@/app/session'
import { ownerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { CredentialFormDialog } from './CredentialFormDialog'
import { RevealButton } from './reveal/RevealButton'

function provider(me: Me = ownerMe) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const session: SessionState = {
    me,
    isPending: false,
    isError: false,
    error: undefined,
    refetch: () => undefined,
  }
  function Wrapper({ children }: PropsWithChildren) {
    const router = useMemo(() => {
      const rootRoute = createRootRoute()
      const accountRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: '/account',
        component: () => null,
      })
      return createRouter({
        routeTree: rootRoute.addChildren([accountRoute]),
        history: createMemoryHistory({ initialEntries: ['/'] }),
      })
    }, [])
    return (
      <QueryClientProvider client={queryClient}>
        <SessionProvider value={session}>
          <RouterContextProvider router={router}>{children}</RouterContextProvider>
        </SessionProvider>
      </QueryClientProvider>
    )
  }
  return { Wrapper, queryClient }
}

describe('credential form by kind', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['ssh', 'Authentication method', 'Password'],
    ['web', 'Password', 'Password'],
    ['snmp-v3', 'Authentication secret', 'Privacy secret'],
    ['snmp-v2c', 'Community string', 'Community string'],
    ['snmp-v1', 'Community string', 'Community string'],
    ['api', 'API key', 'API key'],
  ])('shows fields for %s credentials', (_kind, expectedField, secondField) => {
    const { Wrapper } = provider()
    render(
      <CredentialFormDialog
        open
        mode="add"
        nodeId="n1"
        services={['SSH', 'Web UI']}
        canWrite
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
      { wrapper: Wrapper },
    )
    fireEvent.change(screen.getByLabelText('Credential type'), {
      target: { value: _kind },
    })
    if (_kind === 'ssh') {
      expect(screen.getByLabelText('Authentication method')).toBeInTheDocument()
      expect(screen.getByLabelText('Password')).toBeInTheDocument()
    } else if (_kind === 'snmp-v3') {
      expect(screen.getByLabelText('Authentication secret')).toBeInTheDocument()
      expect(screen.getByLabelText('Privacy secret')).toBeInTheDocument()
    } else {
      expect(screen.getByLabelText(expectedField)).toBeInTheDocument()
      expect(screen.getByLabelText(secondField)).toBeInTheDocument()
    }
  })

  it('clears the secret when closed and reopened', () => {
    const { Wrapper } = provider()
    function FormHarness() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen form
          </button>
          <CredentialFormDialog
            open={open}
            mode="add"
            nodeId="n1"
            services={[]}
            canWrite
            onClose={() => setOpen(false)}
            onSaved={() => undefined}
          />
        </>
      )
    }
    render(<FormHarness />, { wrapper: Wrapper })
    const secret = screen.getByLabelText('Password')
    fireEvent.change(secret, { target: { value: 'temporary-secret-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen form' }))
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it('supports an SSH key paste or file and generates a password with every character class', () => {
    const { Wrapper } = provider()
    render(
      <CredentialFormDialog
        open
        mode="add"
        nodeId="n1"
        services={['SSH']}
        canWrite
        onClose={() => undefined}
        onSaved={() => undefined}
      />,
      { wrapper: Wrapper },
    )
    fireEvent.change(screen.getByLabelText('Authentication method'), {
      target: { value: 'key' },
    })
    expect(screen.getByLabelText('Private key')).toBeInTheDocument()
    expect(screen.getByLabelText('Choose key file')).toHaveAttribute('type', 'file')

    fireEvent.change(screen.getByLabelText('Authentication method'), {
      target: { value: 'password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Generate a secure password' }))
    const generated = (screen.getByLabelText('Password') as HTMLInputElement).value
    expect(generated).toHaveLength(20)
    expect(generated).toMatch(/[A-Z]/)
    expect(generated).toMatch(/[a-z]/)
    expect(generated).toMatch(/[0-9]/)
    expect(generated).toMatch(/[!@#$%&*?\-_]/)
  })
})

describe('secret reveal', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('asks for a reason and one-use code, then removes the secret on expiry without caching it', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setInterval', 'clearInterval'],
    })
    const { Wrapper, queryClient } = provider()
    render(<RevealButton credentialId="c1" field="secret" mode="show" />, { wrapper: Wrapper })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'Firmware check' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    await waitFor(() =>
      expect(
        screen.getByText('Confirm your identity with a fresh authenticator code.'),
      ).toBeInTheDocument(),
    )
    fireEvent.change(screen.getByLabelText('Authenticator code'), {
      target: { value: '000000' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    await waitFor(() =>
      expect(
        screen.getByText('That code is not valid. Enter the 6 digits from your authenticator app.'),
      ).toBeInTheDocument(),
    )
    fireEvent.change(screen.getByLabelText('Authenticator code'), {
      target: { value: '123456' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    await waitFor(() => expect(screen.getByTestId('revealed-c1')).toBeInTheDocument())
    const secret = (screen.getByTestId('revealed-c1') as HTMLInputElement).value
    expect(secret).toMatch(/^sample-/)
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(secret)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(screen.queryByTestId('revealed-c1')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('copies only after reveal and schedules a clipboard clear', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const { Wrapper } = provider()
    render(<RevealButton credentialId="c1" field="secret" mode="copy" label="Copy secret" />, {
      wrapper: Wrapper,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Copy secret' }))
    await screen.findByRole('dialog')
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Ticket review' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    await screen.findByText('Confirm your identity with a fresh authenticator code.')
    fireEvent.change(screen.getByLabelText('Authenticator code'), {
      target: { value: '123456' },
    })
    const timer = vi.spyOn(window, 'setTimeout')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^sample-/)))
    expect(screen.getByText('Clipboard will be cleared in 30 s.')).toBeInTheDocument()
    const timerIndex = timer.mock.calls.findIndex((call) => call[1] === 30_000)
    expect(timerIndex).toBeGreaterThanOrEqual(0)
    const clearClipboard = timer.mock.calls[timerIndex]?.[0]
    const timerId = timer.mock.results[timerIndex]?.value
    if (timerId !== undefined) window.clearTimeout(timerId)
    await act(async () => {
      if (typeof clearClipboard === 'function') clearClipboard()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenLastCalledWith('')
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })

  it.each([
    [
      429,
      'reveal_rate_limited',
      'Too many reveals. Try again in 2 minutes.',
      { 'Retry-After': '120' },
    ],
    [403, 'totp_required', 'Set up two-factor authentication to reveal secrets', {}],
    [403, 'forbidden', 'You do not have permission to reveal this secret.', {}],
    [
      503,
      'vault_locked',
      'Vault is locked: the key file is missing on the server. See docs/ops/vault.md',
      {},
    ],
  ])('explains %s reveal errors in plain language', async (status, code, message, headers) => {
    server.use(
      http.post('/api/v1/credentials/:id/reveal', () =>
        HttpResponse.json(
          { type: 'about:blank', status, title: 'Request failed', code },
          { status, headers: { 'content-type': 'application/problem+json', ...headers } },
        ),
      ),
    )
    const { Wrapper } = provider()
    render(<RevealButton credentialId="c1" field="secret" mode="show" />, { wrapper: Wrapper })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }))
    fireEvent.change(await screen.findByLabelText(/Reason/), {
      target: { value: 'Ticket review' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reveal secret' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText(code)).not.toBeInTheDocument()
  })
})
