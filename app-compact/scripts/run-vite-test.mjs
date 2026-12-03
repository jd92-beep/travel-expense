import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const testFiles = process.argv.slice(2);

if (!testFiles.length || testFiles.some(file => !/^(?:\.\/)?scripts\/[\w-]+\.test\.ts$/.test(file))) {
  console.error('Usage: node scripts/run-vite-test.mjs scripts/<name>.test.ts [...]');
  process.exit(1);
}

// Unit processes and interactive dev servers may use different fixture environments.
const cacheDir = await mkdtemp(join(tmpdir(), 'compact-vite-test-'));
let server;
try {
  server = await createServer({
    appType: 'custom',
    cacheDir,
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  for (const file of testFiles) await server.ssrLoadModule('/' + file.replace(/^\.\//, ''));
} finally {
  try {
    await server?.close();
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
}
