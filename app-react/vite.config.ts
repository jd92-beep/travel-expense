import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
const base = process.env.VITE_BASE_PATH || (process.env.VERCEL ? '/' : '/travel-expense/react/');
const srcPath = fileURLToPath(new URL('./src', import.meta.url));
const cnPath = fileURLToPath(new URL('./src/lib/cn.ts', import.meta.url));
const appRoot = fileURLToPath(new URL('.', import.meta.url));
const contracts = fileURLToPath(new URL('../contracts', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // A disposable test server should never load developer credentials.
  envDir: process.env.REACT_SMOKE_SAFE_MODE === '1' ? false : undefined,
  cacheDir: process.env.REACT_SMOKE_SAFE_MODE === '1' ? process.env.REACT_SMOKE_CACHE : undefined,
  base,
  resolve: {
    // Shared TSX resolves against this app's runtime, never a second React.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@/lib/cn': cnPath,
      '@': srcPath,
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /\/node_modules\/(?:react|react-dom|scheduler)\// },
            { name: 'supabase-vendor', test: /\/node_modules\/@supabase\// },
          ],
        },
      },
    },
  },
  server: {
    ...(process.env.REACT_SMOKE_SAFE_MODE === '1' ? { watch: null, hmr: false } : {}),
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
