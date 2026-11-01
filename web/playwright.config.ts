import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

const chromeFromEnv = process.env.PW_CHROME_PATH
const defaultChrome = '/usr/bin/google-chrome'
const executablePath = [chromeFromEnv, defaultChrome].find(
  (candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate),
)

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
  },
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
    },
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort',
    url: 'http://127.0.0.1:5173',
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
