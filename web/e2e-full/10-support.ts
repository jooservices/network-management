import type { Page } from '@playwright/test'
import { apiJson } from './helpers'

/** Remove the devices a spec made (archive, then delete for good) so the shared sample lab is back to its 23 devices. */
export async function removeNodesNamed(page: Page, prefix: string): Promise<void> {
  for (const archived of ['false', 'true']) {
    const found = await apiJson(
      page,
      'GET',
      `/nodes?q=${encodeURIComponent(prefix)}&archived=${archived}&limit=200`,
    )
    for (const node of (found.body.items ?? []) as Array<{
      id: string
      name: string
      version: number
      archived: boolean
    }>) {
      if (!node.name.startsWith(prefix)) continue
      if (!node.archived) {
        const csrf = (await page.context().cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
        await page.request.post(`/api/v1/nodes/${node.id}/archive`, {
          headers: { 'X-CSRF-Token': csrf, 'If-Match': `"${node.version}"` },
        })
      }
      await apiJson(
        page,
        'DELETE',
        `/nodes/${node.id}?confirm_name=${encodeURIComponent(node.name)}`,
      )
    }
  }
}

/** How many active devices the inventory holds right now. */
export async function activeCount(page: Page): Promise<number> {
  return (await apiJson(page, 'GET', '/nodes?limit=1')).body.total as number
}
