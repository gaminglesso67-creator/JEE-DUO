import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["list"], ["json", { outputFile: "test-results/e2e-results.json" }]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npx next start -p 3100 -H 127.0.0.1",
    url: "http://127.0.0.1:3100/login",
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      JEE_DUO_LOCAL_ENGINE: "true",
      JEE_DUO_SEED_DEV_FIXTURES: "true",
      JEE_DUO_DATA_DIR: ".local-data-e2e",
      JEE_DUO_SESSION_SECRET: "e2e-test-session-secret-32-chars-minimum-key-012345",
      NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100",
    },
  },
});
