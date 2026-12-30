import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const loopback = { host: '127.0.0.1', port: 8904, strictPort: true };

export default defineConfig({
  plugins: [react()],
  // The Admin browser is same-origin only. It needs no environment secrets,
  // including local VITE_* values intended for another application.
  envDir: false,
  server: {
    ...loopback,
    fs: {
      strict: true,
      // Some worktrees symlink node_modules; allow that directory alone.
      allow: [root, realpathSync(resolve(root, 'node_modules'))],
      deny: [
        '**/.env*', '**/.dev.vars*', '**/*.{crt,pem,jks,p12,keystore}', '**/.git/**',
        '**/secrets.local.*', '**/.broker-vault-session*.json', '**/keystore.properties',
        '**/credential-seed*.json', '**/credential-vault*.json', '**/.wrangler/**',
        '**/.tmp/**', '**/.impeccable/**', '**/test-results/**', '**/.vercel/**',
        root + '/server/**', root + '/api/**',
      ],
    },
  },
  preview: loopback,
});
