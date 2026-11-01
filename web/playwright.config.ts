import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

const chromeFromEnv = process.env.PW_CHROME_PATH
const defaultChrome = '/usr/bin/google-chrome'
const executablePath = [chromeFromEnv, defaultChrome].find(
  (candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate),
)

// Parallel worktrees can share a machine; E2E_PORT moves this run off a port another one is using.
const port = process.env.E2E_PORT ?? '5173'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
  },
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      maxDiffPixelRatio: 0.02, // anti-aliasing and the map's canvas move a few pixels between runs
    },
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      VITE_USE_MSW: 'true',
    },
  },
  projects: [
    {
      name: 'chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        colorScheme: 'light',
        launchOptions: executablePath ? { executablePath } : {},
      },
    },
  ],
})
