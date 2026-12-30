import { defineConfig, devices } from "@playwright/test";

const server = process.env.KP_TEST_PREVIEW === "1" ? "preview" : "dev";
const runningServer = process.env.KP_TEST_BASE_URL;
const localChromium = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: runningServer ?? "http://127.0.0.1:5177",
    ...devices["Desktop Chrome"],
    launchOptions: localChromium
      ? { executablePath: localChromium }
      : undefined,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: runningServer ? undefined : {
    command: `pnpm ${server} --host 127.0.0.1 --port 5177 --strictPort`,
    url: "http://127.0.0.1:5177",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
