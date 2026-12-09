import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = process.env.SECURITY_SCAN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const rangeArg = args.includes('--range') ? args[args.indexOf('--range') + 1] : null;
const ignoredDirs = new Set(['.git', '.gitnexus', 'node_modules', 'graphify-out', '.wrangler']);
const ignoredFiles = new Set(['package-lock.json']);
const textExts = new Set([
  '.css', '.html', '.js', '.json', '.jsonc', '.md', '.mjs', '.ts', '.tsx', '.txt', '.toml', '.yml', '.yaml',
]);

const patterns = [
  { name: 'Kimi/Moonshot key', re: /\bsk-kimi-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Generic long sk key', re: /\bsk-[A-Za-z0-9_-]{40,}\b/g },
  { name: 'Notion token', re: /\bntn_[A-Za-z0-9]{20,}\b/g },
  { name: 'Legacy Notion secret token', re: /\bsecret_[A-Za-z0-9]{20,}\b/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/g },
  { name: 'Hardcoded bearer token', re: /Bearer\s+(?!\[redacted\]|<|TOKEN|PLACEHOLDER|\$\{)[A-Za-z0-9._-]{16,}/gi },
  { name: 'Likely plaintext unlock PIN', re: /\b(?:pin|passcode|password|unlock)\w*\b.{0,80}(['"`])\d{4}\1/gi },
  { name: 'Inline session secret assignment', re: /\b(APP_SESSION_SECRET|CREDENTIALS_KEK|ADMIN_ROTATION_HASH)\s*[:=]\s*(['"`])(?!(?:<|replace-|placeholder|pbkdf2:|\$\{))/gi },
  { name: 'Inline broker/admin passphrase assignment', re: /\b(ADMIN_PASSPHRASE|BROKER_ADMIN_PASSPHRASE|BROKER_UNLOCK_PASSWORD|APP_UNLOCK_PASSPHRASE)\s*[:=]\s*(['"`])(?!(?:<|replace-|placeholder|test-|fake-|dummy-|\$\{))[^'"`\r\n]{12,}\2/gi },
];

const publicBuildPatterns = [
  { name: 'Direct Notion token prompt in public build', re: /Notion Integration Token|direct API|ntn_abc123/gi },
];

function ext(name) {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i);
}

function isGitIgnored(rel) {
  try {
    execFileSync('git', ['check-ignore', '--quiet', '--', rel], { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Encoding is not protection: also scan base64 literals, escaped text and split string literals, decoded.
function decodedViews(content) {
  const views = [];
  const joined = content.replace(/(['"`])\s*\+\s*\1/g, '');
  if (joined !== content) views.push(joined);
  const unescaped = content.replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, (_, x, u) => String.fromCharCode(parseInt(x || u, 16)));
  if (unescaped !== content) views.push(unescaped);
  for (const m of content.matchAll(/['"`]([A-Za-z0-9+/_-]{24,}={0,2})['"`]/g)) {
    const text = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    if (/^[\x20-\x7e]+$/.test(text)) views.push(text);
  }
  return views;
}

function scanText(rel, content) {
  const lines = content.split(/\r?\n/);
  const views = [{ text: content, decoded: false }, ...decodedViews(content).map((text) => ({ text, decoded: true }))];
  const rules = rel.startsWith('_site/') || rel.startsWith('app-react/dist/') ? [...patterns, ...publicBuildPatterns] : patterns;
  for (const { text, decoded } of views) {
    for (const { name, re } of rules) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text))) {
        if (decoded && content.includes(match[0])) continue; // already reported from the raw view
        const line = decoded ? 0 : text.slice(0, match.index).split(/\r?\n/).length;
        const shown = decoded ? '(decoded or joined literal)' : lines[line - 1]?.slice(0, 180).replace(match[0], '[redacted]') || '';
        findings.push({ name: decoded ? `${name} (encoded)` : name, file: rel, line, text: shown });
      }
    }
  }
}

function git(argv) {
  return execFileSync('git', argv, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (ignoredDirs.has(entry)) continue;
    const path = join(dir, entry);
    const rel = relative(repoRoot, path);
    if (isGitIgnored(rel)) continue;
    if (ignoredFiles.has(entry)) continue;
    const stat = statSync(path);
    if (stat.isDirectory()) {
      yield* walk(path);
      continue;
    }
    if (stat.size > 2_000_000) continue;
    if (!textExts.has(ext(entry))) continue;
    yield rel;
  }
}

const findings = [];
if (args.includes('--staged')) {
  // pre-commit: the exact blobs about to be committed, not the working tree.
  for (const rel of git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).split('\0').filter(Boolean)) {
    if (ignoredFiles.has(rel.split('/').pop()) || !textExts.has(ext(rel))) continue;
    scanText(rel, git(['show', `:${rel}`]));
  }
} else if (rangeArg) {
  // pre-push / CI: every outgoing commit, including messages and files deleted later in the range.
  for (const sha of git(['rev-list', ...rangeArg.split(/\s+/)]).split('\n').filter(Boolean)) {
    scanText(`commit ${sha.slice(0, 12)}`, git(['show', '-p', '--no-color', '--format=%B', sha]));
  }
} else {
  for (const rel of walk(repoRoot)) scanText(rel, readFileSync(join(repoRoot, rel), 'utf8'));
}

if (findings.length) {
  console.error('Secret scan failed:');
  for (const item of findings) {
    console.error(`- ${item.name}: ${item.file}:${item.line} ${item.text}`);
  }
  process.exit(1);
}

console.log('Secret scan passed');
