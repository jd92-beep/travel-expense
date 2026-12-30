// Exercise the actual Vite rules against disposable files, never a developer's
// .env, private keys or local service configuration.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
for (const client of ['app-compact', 'app-react', 'app-admin-kanban']) {
  const source = join(repo, client);
  const require = createRequire(join(source, 'package.json'));
  const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
  const sandbox = await mkdtemp(join(tmpdir(), 'travel-client-fixture-'));
  const app = join(sandbox, client);
  const marker = 'synthetic-denied-dev-file';
  let server;
  try {
    await mkdir(app);
    await mkdir(join(sandbox, 'contracts'));
    await symlink(join(source, 'node_modules'), join(app, 'node_modules'), 'dir');
    await writeFile(join(app, 'package.json'), '{"type":"module"}');
    await writeFile(join(app, 'visible.txt'), 'visible');
    await copyFile(join(source, 'vite.config.ts'), join(app, 'vite.config.ts'));
    const files = ['secrets.local.js', '.env.local', '.dev.vars', 'keystore.properties', 'client.keystore', 'client.pem'];
    if (client === 'app-admin-kanban') {
      for (const folder of ['server', 'api', '.vercel']) {
        await mkdir(join(app, folder));
        files.push(folder + '/private-fixture.txt');
      }
    }
    for (const file of files) await writeFile(join(app, file), marker);
    const sibling = join(sandbox, 'private-fixture.txt');
    await writeFile(sibling, marker);
    server = await createServer({
      root: app, envDir: false, logLevel: 'silent',
      cacheDir: join(sandbox, 'cache'), optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    });
    if (client === 'app-admin-kanban') {
      assert.equal(server.config.server.strictPort, true);
      assert.equal(server.config.preview.host, '127.0.0.1');
      assert.equal(server.config.server.fs.allow.length, 2);
    }
    await server.listen();
    const base = 'http://127.0.0.1:' + server.httpServer.address().port + server.config.base;
    const get = path => fetch(base + path, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.equal(await (await get('visible.txt')).text(), 'visible');
    for (const path of [...files, '@fs/' + sibling]) {
      const response = await get(path);
      assert.ok([403, 404].includes(response.status), client + ': unexpected status for ' + path);
      assert.ok(!(await response.text()).includes(marker));
    }
    console.log(client, 'Vite denied all synthetic private fixtures');
  } finally {
    await server?.close();
    await rm(sandbox, { recursive: true, force: true });
  }
}
