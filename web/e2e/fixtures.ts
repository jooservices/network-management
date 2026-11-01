import { test as base, expect } from '@playwright/test'

export const test = base.extend({
  page: async ({ page }, use) => {
    const problems: string[] = []

    page.on('console', (message) => {
      if (message.type() !== 'error') {
        return
      }
      const text = message.text()
      // Chromium prints this for the HTTP 500 the error-state route returns on purpose.
      // It is the browser's network status line, not an application console.error.
      if (text.startsWith('Failed to load resource: the server responded with a status of 500')) {
        return
      }
      problems.push(`console error: ${text}`)
    })
    page.on('pageerror', (error) => {
      problems.push(`page error: ${error.message}`)
    })
    page.on('requestfailed', (request) => {
      const errorText = request.failure()?.errorText ?? ''
      // Reloads and React strict-mode remounts abort in-flight requests.
      if (errorText.includes('ERR_ABORTED')) {
        return
      }
      problems.push(`failed request: ${request.method()} ${request.url()} ${errorText}`.trim())
    })

    await use(page)
    expect(problems, problems.join('\n')).toEqual([])
  },
})

export { expect }
