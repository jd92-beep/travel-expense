const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.cjs',
  use: {
    serviceWorkers: 'block',
    launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] },
    baseURL: 'http://127.0.0.1:8904',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:8904/',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
