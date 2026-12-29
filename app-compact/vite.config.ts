import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const base = process.env.VITE_BASE_PATH || (process.env.VERCEL ? '/' : '/travel-expense/compact/');
const srcPath = fileURLToPath(new URL('./src', import.meta.url));
const cnPath = fileURLToPath(new URL('./src/lib/cn.ts', import.meta.url));
const appRoot = fileURLToPath(new URL('.', import.meta.url));
const contracts = fileURLToPath(new URL('../contracts', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'public-page-script-policy',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'self'" }, injectTo: 'head-prepend' }];
    },
  }],
  // Disposable smoke fixtures must never inherit this machine's live .env.
  envDir: process.env.COMPACT_SMOKE_SAFE_MODE === '1' ? false : undefined,
  cacheDir: process.env.COMPACT_SMOKE_SAFE_MODE === '1' ? process.env.COMPACT_SMOKE_CACHE : undefined,
  base,
  build: {
    rolldownOptions: {
      output: {
        // The live deploy gate (smoke:deploy-live) proves the broker client shipped by its
        // own credentialBroker-*.js asset; keep it a named chunk regardless of lazy-load shape.
        manualChunks(id: string) {
          if (id.includes('/src/lib/credentialBroker.')) return 'credentialBroker';
          // Keep React cacheable across itinerary, UI and broker-only releases.
          if (/[/]node_modules[/](react|react-dom|scheduler)[/]/.test(id)) return 'react-runtime';
          return undefined;
        },
      },
    },
  },
  resolve: {
    // Shared TSX resolves against this app's runtime, never a second React.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@/lib/cn': cnPath,
      '@': srcPath,
    },
  },
  server: {
    // Concurrent edits must not reload a fixture halfway through a user flow.
    ...(process.env.COMPACT_SMOKE_SAFE_MODE === '1' ? { watch: null, hmr: false } : {}),
    fs: {
      // Never expose sibling apps, local service configuration or audit output.
      allow: [appRoot, contracts],
      deny: [
        '**/.env*', '**/.dev.vars*', '**/*.{crt,pem,jks,p12,keystore}', '**/.git/**',
        '**/secrets.local.*', '**/.broker-vault-session*.json', '**/keystore.properties',
        '**/credential-seed*.json', '**/credential-vault*.json', '**/.wrangler/**',
        '**/.tmp/**', '**/.impeccable/**', '**/test-results/**',
      ],
    },
  },
});
