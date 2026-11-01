import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

const chrome = [process.env.PW_CHROME_PATH, '/usr/bin/google-chrome'].find(
  (p): p is string => typeof p === 'string' && existsSync(p),
)

// Full-stack end-to-end: the real server (Go binary, PostgreSQL, sample lab, simulated probers), the real built web app, no mocks.
// The specs run in order and share one database, so there is a single worker.
export default defineConfig({
  testDir: '.',
  testIgnore: process.env.E2E_SKIP_FIRST_RUN ? /01-first-run/ : undefined,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../e2e-full-report' }]],
  timeout: 120_000,
  outputDir: process.env.E2E_OUT ?? 'test-results-full',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:18080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 900 },
    launchOptions: chrome ? { executablePath: chrome } : {},
  },
})
