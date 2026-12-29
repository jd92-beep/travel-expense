import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const textExts = new Set([
  '.css', '.html', '.js', '.json', '.jsonc', '.md', '.mjs', '.ts', '.tsx', '.txt', '.toml', '.yml', '.yaml',
  '.cjs', '.jsx', '.sql', '.py', '.map', '.xml', '.sh', '.mts', '.cts', '.svg', '.webmanifest',
  '.java', '.kt', '.gradle', '.properties', '.patch', '.env', '.swift', '.config', '.conf',
]);
const buildDirs = ['_site', 'app-compact/dist', 'app-react/dist', 'app-admin-kanban/dist', 'workers/credential-broker/dist'];

const patterns = [
  { name: 'Privileged token claims', re: /"role"\s*:\s*"service_role"/g },
  { name: 'Privileged Supabase token', re: /\bsb_secret_[\w-]{15,}/g },
  { name: 'Cloud access key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: 'Git hosting token', re: /\b(?:gh[pousr]_[0-9A-Za-z]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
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

// This command is run from several packages. Ask Git once for the exact
// working-tree population instead of running check-ignore for each entry.
function checkParents(path, seen) {
  for (let dir = dirname(path); dir !== repoRoot && !seen.has(dir); dir = dirname(dir)) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Unexpected input symlink');
    seen.add(dir);
  }
}

function inputs(parents) {
  const parsed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const files = new Set(parsed.split('\0').filter(Boolean));
  if (!files.size) throw new Error('No Git inputs');
  function includeBuild(rel) {
    const path = join(repoRoot, rel);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error('Unexpected build symlink');
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) includeBuild(rel + '/' + entry);
    } else if (stat.isFile()) files.add(rel);
  }
  for (const dir of buildDirs) {
    checkParents(join(repoRoot, dir), parents);
    includeBuild(dir);
  }
  return files;
}

// Exact synthetic values in browser tests. Do not exempt arbitrary test
// files, provider tokens, or any inputs to a deployed client.
function knownFixture(name, file, value) {
  // The same exact mock header occurs in portability/fixture patches.
  if (name === 'Hardcoded bearer token' && /^Bearer (?:test-access-token)$/.test(value) && file.endsWith('.patch')) return true;
  if (!/^(?:app-(?:compact|react)\/tests\/[\w-]+\.spec|scripts\/[\w-]+-smoke)\.cjs$/.test(file)) return false;
  if (name === 'Hardcoded bearer token') {
    return /^Bearer (?:test-access-token|synthetic-test-token|(?:expired|fresh|valid)\.jwt\.token)$/.test(value);
  }
  return name === 'Likely plaintext unlock PIN' && file.endsWith('/auth-broker-smoke.spec.cjs')
    && /^password\)\.toBe\('\d{4}'$/.test(value);
}

// Inspect common literal encodings without evaluating scripts or executing
// atob expressions. This is an extra local check, not a history/incident scan.
function* variants(text) {
  yield [text, 'plain'];
  const hex = text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4}))/gi,
    (_, x, u) => String.fromCharCode(parseInt(x || u, 16)));
  const joined = hex.replace(/['"`]\s*\+\s*['"`]/g, '');
  if (hex !== text) yield [hex, 'escaped'];
  if (joined !== hex) yield [joined, 'split'];
  const candidates = /(?:^|[^a-zA-Z0-9+/_-])([a-zA-Z0-9+/_-]{24,}={0,2})(?![a-zA-Z0-9+/_=-])/g;
  for (const match of joined.matchAll(candidates)) {
    if (match[1].length > 131072) continue;
    const data = Buffer.from(match[1], 'base64').toString('utf8');
    if (/[\0\uFFFD]/.test(data)) continue;
    yield [data, 'encoded', match.index];
  }
}

const findings = [];
function inspect(file, content, build) {
  const rules = build ? [...patterns, ...publicBuildPatterns] : patterns;
  for (const [value, encoding, origin] of variants(content)) {
    for (const { name, re } of rules) {
      re.lastIndex = 0;
      for (const match of value.matchAll(re)) {
        if (knownFixture(name, file, match[0])) continue;
        // Never log a matching line or neighboring values. A decoded token
        // reports its containing literal, not the decoded source text.
        const offset = origin ?? match.index;
        const line = content.slice(0, offset).split('\n').length;
        findings.push({ name, file, line, encoding });
        break;
      }
    }
  }
}

function main() {
  let checked = 0;
  let artifacts = 0;
  const parents = new Set();
  for (const file of inputs(parents)) {
    const path = join(repoRoot, file);
    checkParents(path, parents);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue; // deleted in the worktree, still in the index
    if (stat.isSymbolicLink()) throw new Error('Unexpected tracked symlink');
    if (!stat.isFile()) continue;
    if (/(?:^|\/)(?:\.env(?:\..*)?|secrets\.local\.js|\.dev\.vars(?:\..*)?|.*\.(?:jks|p12|pem|keystore|p8))$/i.test(file)
      && !/\.(?:sample|example)$/i.test(file)) {
      findings.push({ name: 'Unexpected sensitive input', file, line: 1, encoding: 'path' });
      continue;
    }
    if (!textExts.has(extname(file).toLowerCase())) continue;
    const build = buildDirs.some(dir => file.startsWith(dir + '/'));
    inspect(file, readFileSync(path, 'utf8'), build);
    checked += 1;
    if (build) artifacts += 1;
  }
  if (findings.length) {
    console.error('Secret scan failed (values withheld):');
    for (const item of findings.slice(0, 50)) {
      console.error('- ' + item.name + ': ' + JSON.stringify(item.file) + ':' + item.line + ' [' + item.encoding + ']');
    }
    process.exitCode = 1;
    return;
  }
  console.log('Secret scan passed: ' + checked + ' text inputs including ' + artifacts + ' build files');
}

try {
  main();
} catch {
  console.error('Secret scan incomplete: check Git access, file permissions and symlinks. No values printed.');
  process.exitCode = 1;
}
