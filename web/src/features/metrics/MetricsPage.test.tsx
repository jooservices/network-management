import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { renderApp } from '@/test/renderApp'

it('lists every device with latency, loss, uptime and a trend, and says when nothing was checked yet', async () => {
  const app = renderApp('/metrics')
  render(app.element)
  expect(await screen.findByRole('heading', { name: 'Metrics' })).toBeVisible()
  const row = await screen.findByRole('row', { name: /sim-ds925/ })
  expect(within(row).getByText('3.2 ms')).toBeVisible()
  expect(within(row).getByText('100%')).toBeVisible()
  expect(within(row).getByRole('img', { name: /Ping trend of sim-ds925/ })).toBeVisible()
  const idle = screen.getByRole('row', { name: /sim-plain-01/ })
  expect(within(idle).getByText('Not checked yet')).toBeVisible()
  expect(within(idle).getByText('No data')).toBeVisible()
  expect(screen.getByText('Showing 3 of 3 devices')).toBeVisible()
})

it('searches by name', async () => {
  const user = userEvent.setup()
  const app = renderApp('/metrics')
  render(app.element)
  await screen.findByRole('row', { name: /sim-ds925/ })
  await user.type(screen.getByRole('textbox', { name: 'Search devices' }), 'printer')
  expect(await screen.findByText('Showing 1 of 1 devices')).toBeVisible()
  expect(screen.queryByRole('row', { name: /sim-ds925/ })).toBeNull()
})
