import type { AdminSession } from './types';

// The lazy workspace registers its own disposers. Logging out must not wait
// for an import, load a protected chunk on /login, or clear the *next* session.
let scope = new AbortController();
let idle = 0;
let absolute = 0;
let lastAction = 0;
const IDLE_MS = 10 * 60_000;

export function adminActivity(event: Event) {
  const now = Date.now();
  // A dashboard refresh is not human activity. Background reads must not
  // keep an abandoned operator's console unlocked.
  if (idle && event.isTrusted && now < Math.min(idle, absolute, lastAction + IDLE_MS)) lastAction = now;
}
let expiryTimer: number | undefined;
const disposers = new Set<() => void>();

export function onAdminBoundary(dispose: () => void) {
  disposers.add(dispose);
  return () => { disposers.delete(dispose); };
}

export function adminScope() {
  return scope.signal;
}

export function checkAdminExpiry() {
  window.clearTimeout(expiryTimer);
  if (!idle) return;
  const remaining = Math.min(idle, absolute, lastAction + IDLE_MS) - Date.now();
  if (remaining <= 0) {
    window.dispatchEvent(new Event('admin:unauthorized'));
    return;
  }
  expiryTimer = window.setTimeout(checkAdminExpiry, Math.min(remaining, 2_147_483_647));
}

export function resetAdminBoundary(session: AdminSession | null) {
  const previous = scope;
  scope = new AbortController();
  idle = session ? Date.parse(session.idleExpiresAt) : 0;
  absolute = session ? Date.parse(session.absoluteExpiresAt) : 0;
  lastAction = session ? Date.now() : 0;
  previous.abort();
  for (const dispose of disposers) dispose();
  checkAdminExpiry();
}

function assertSession() {
  if (Date.now() < Math.min(idle, absolute, lastAction + IDLE_MS)) return;
  checkAdminExpiry();
  throw new DOMException('Admin session is no longer active', 'AbortError');
}

// One same-origin boundary for authentication, JSON and audited binary
// requests. The deadline covers response bodies as well as headers.
export async function withAdminResponse<T>(
  path: string,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
  preSession = false,
): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (!path.startsWith('/api/admin/') || !url.pathname.startsWith('/api/admin/')
    || url.origin !== window.location.origin || url.hash) throw new Error('Invalid admin API path');
  const current = adminScope();
  current.throwIfAborted();
  init.signal?.throwIfAborted();
  if (!preSession) assertSession();

  const request = new AbortController();
  const stop = () => request.abort();
  current.addEventListener('abort', stop, { once: true });
  init.signal?.addEventListener('abort', stop, { once: true });
  const timeout = window.setTimeout(() => request.abort(new DOMException('Admin request timed out', 'TimeoutError')), 40_000);
  try {
    const response = await fetch(url.href, {
      ...init,
      credentials: 'same-origin',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    if (!preSession) {
      assertSession();
      // A non-JSON login proxy page is still a 401. Never let a late response
      // from a canceled tab/session log the next operator out.
      if (response.status === 401) {
        window.dispatchEvent(new Event('admin:unauthorized'));
        throw new DOMException('Admin session expired', 'AbortError');
      }
      // Only an authenticated BFF response can extend idle time. No polling
      // just to keep an abandoned console alive, and no moving absolute expiry.
      const renewed = Date.parse(response.headers.get('x-admin-idle-expires-at') || '');
      if (response.ok && renewed > idle && renewed <= absolute) {
        idle = renewed;
        checkAdminExpiry();
      }
    }
    const result = await read(response);
    request.signal.throwIfAborted();
    if (!preSession) assertSession();
    return result;
  } finally {
    window.clearTimeout(timeout);
    current.removeEventListener('abort', stop);
    init.signal?.removeEventListener('abort', stop);
  }
}
