import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import {
  emptyDashboardSummary,
  ownerDashboardSummary,
  viewerDashboardSummary,
} from '@/mocks/dashboard'
import { emptyMe, viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'

function renderAt(path = '/') {
  queryClient.clear()
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, ...view }
}

beforeEach(() => {
  localStorage.clear()
})

it('renders the owner dashboard with status links, longest problems, breakdowns and permitted audit highlights', async () => {
  renderAt()

  expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeVisible()
  const totalLink = await screen.findByRole('link', { name: '23 Total' })
  expect(totalLink.getAttribute('href')).toContain('/inventory?status=all')
  expect(screen.getByRole('link', { name: /1 Offline/ }).getAttribute('href')).toContain(
    'status=offline',
  )
  expect(screen.getByText('1 powered off')).toBeVisible()
  expect(screen.getByText('0 unreachable (parent down)')).toBeVisible()

  const attention = screen.getByRole('region', { name: 'Needs attention' })
  expect(
    within(attention)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['sim-esxi-02', 'sim-printer', 'sim-rpi-jump-02', 'sim-plain-01'])
  expect(screen.getByText('By type')).toBeVisible()
  expect(screen.getByText('By zone')).toBeVisible()
  expect(
    screen.getByRole('link', { name: '7 devices waiting for review' }).getAttribute('href'),
  ).toContain('tab=unrecognised')
  expect(screen.getByRole('heading', { name: 'Audit highlights' })).toBeVisible()
  expect(document.title).toBe('Dashboard')
})

it('hides empty needs-attention and audit sections for a viewer without audit permission', async () => {
  server.use(
    http.get('/api/v1/me', () =>
      HttpResponse.json({
        ...viewerMe,
        permissions: viewerMe.permissions.filter((permission) => permission !== 'audit.read'),
      }),
    ),
    http.get('/api/v1/dashboard/summary', () => HttpResponse.json(viewerDashboardSummary)),
  )

  renderAt()

  expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await screen.findByRole('heading', { name: 'Inventory breakdown' })
  expect(screen.queryByRole('region', { name: 'Needs attention' })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Audit highlights' })).not.toBeInTheDocument()
  expect(screen.queryByTestId('nav-discovery')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('link', { name: '7 devices waiting for review' }),
  ).not.toBeInTheDocument()
})

it('shows the empty dashboard action and navigates to discovery', async () => {
  const user = userEvent.setup()
  server.use(
    http.get('/api/v1/me', () => HttpResponse.json(emptyMe)),
    http.get('/api/v1/dashboard/summary', () => HttpResponse.json(emptyDashboardSummary)),
  )
  const { router } = renderAt()

  expect(await screen.findByRole('heading', { name: 'Nothing to show yet' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Add a discovery target' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/discovery'))
})

it('keeps a loading skeleton while the dashboard request is pending', async () => {
  server.use(
    http.get('/api/v1/dashboard/summary', async () => {
      await delay(80)
      return HttpResponse.json(ownerDashboardSummary)
    }),
  )

  renderAt()

  expect(await screen.findByTestId('dashboard-loading')).toBeInTheDocument()
  expect(await screen.findByRole('heading', { name: 'Needs attention' })).toBeVisible()
})

it('maps dashboard errors to plain language and retries the request', async () => {
  const user = userEvent.setup()
  let attempts = 0
  server.use(
    http.get('/api/v1/dashboard/summary', () => {
      attempts += 1
      if (attempts === 1) {
        return HttpResponse.json(
          {
            type: 'about:blank',
            title: 'Server error',
            status: 500,
            detail: 'private stack',
            code: 'internal_error',
          },
          {
            status: 500,
            headers: {
              'content-type': 'application/problem+json',
              'X-Request-ID': 'req-dashboard-test',
            },
          },
        )
      }
      return HttpResponse.json(ownerDashboardSummary)
    }),
  )

  renderAt()

  const errorHeading = await screen.findByRole('heading', { name: 'Something went wrong' })
  const error = errorHeading.closest('[data-state="error"]')
  expect(error).not.toBeNull()
  expect(
    within(error as HTMLElement).getByText(
      'Something went wrong on the server. Request id req-dashboard-test.',
    ),
  ).toBeVisible()
  expect(screen.queryByText('private stack')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('heading', { name: 'Needs attention' })).toBeVisible()
  expect(attempts).toBe(2)
})

it('uses the response tab title when offline devices need attention', async () => {
  const offlineSummary = {
    ...ownerDashboardSummary,
    counts: { ...ownerDashboardSummary.counts, offline: 2 },
    tab_title: '(1) Dashboard',
  }
  server.use(http.get('/api/v1/dashboard/summary', () => HttpResponse.json(offlineSummary)))

  renderAt()

  await waitFor(() => expect(document.title).toBe('(1) Dashboard'))
})
