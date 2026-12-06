import { defineConfig } from '@playwright/test';
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0';
const port = Number(process.env.BLE_TEST_PORT ?? 4174);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('BLE_TEST_PORT must be a loopback test port (1024–65535).');
const url = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: './tests', testMatch: '**/*.spec.mjs', workers: 1, reporter: 'list',
  use: { baseURL: url, browserName: 'chromium', viewport: { width: 1360, height: 1000 } },
  webServer: {
    command: `npm exec -- vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url, reuseExistingServer: false,
  },
});
