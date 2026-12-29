import { defineConfig } from '@playwright/test'

/** Browser tests against the built app and a real server; each test starts its own on a free port (e2e/fixtures.ts). */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 30_000,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  expect: { timeout: 5_000 },
  use: { actionTimeout: 5_000, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1440, height: 900 }, trace: process.env.CI ? 'retain-on-failure' : 'off' },
})
