import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

const chromeFromEnv = process.env.PW_CHROME_PATH
const defaultChrome = '/usr/bin/google-chrome'
const executablePath = [chromeFromEnv, defaultChrome].find(
  (candidate): candidate is string => typeof candidate === 'string' && existsSync(candidate),
)

const widths = [1280, 1440, 1920, 768] as const
const colorSchemes = ['light', 'dark'] as const

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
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
      VITE_USE_MSW: 'false',
    },
  },
  projects: widths.flatMap((width) =>
    colorSchemes.map((colorScheme) => ({
      name: `${width}-${colorScheme}`,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width, height: 800 },
        deviceScaleFactor: 1,
        colorScheme,
        launchOptions: executablePath ? { executablePath } : {},
      },
    })),
  ),
})
