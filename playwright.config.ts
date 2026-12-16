import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4200',
    trace: 'on-first-retry',
  },
  // Skip local serve when pointing at production / remote (accuracy baseline A).
  webServer:
    process.env.BASE_URL && !/localhost|127\.0\.0\.1/i.test(process.env.BASE_URL)
      ? undefined
      : {
          command: 'npm run start',
          url: 'http://localhost:4200',
          reuseExistingServer: !process.env.CI,
          timeout: 180000,
        },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  // Default 2.5m; regression-baseline.spec sets its own ~16m timeout for cold loads.
  timeout: 150000,
});
