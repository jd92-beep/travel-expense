import { startAuthentication, startRegistration } from '@simplewebauthn/browser';

import { adminScope, withAdminResponse } from './adminBoundary';
import type { AdminSession } from './types';

const LEGACY_SESSION_KEY = 'travel-expense-admin-kanban:session:v1';

export class AdminApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly requestId?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export const PASSKEY_FOCUS_GUIDANCE = 'Passkey 需要此 Chrome 分頁或視窗有焦點。請返回後再試一次。';

export function ensureWebAuthnFocus() {
  if (!document.hasFocus()) {
    throw new AdminApiError(PASSKEY_FOCUS_GUIDANCE, 'WEBAUTHN_FOCUS_REQUIRED', 409);
  }
}

async function runWebAuthnCeremony<T>(start: () => Promise<T>): Promise<T> {
  ensureWebAuthnFocus();
  try {
    const current = adminScope();
    const response = await start();
    current.throwIfAborted();
    return response;
  } catch (error) {
    if (error instanceof Error && /page does not have focus/i.test(error.message)) {
      throw new AdminApiError(PASSKEY_FOCUS_GUIDANCE, 'WEBAUTHN_FOCUS_REQUIRED', 409);
    }
    throw error;
  }
}

function csrfToken(): string {
  const prefix = '__Host-admin_csrf=';
  const part = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
  try { return part ? decodeURIComponent(part.slice(prefix.length)) : ''; } catch { return ''; }
}

// Login and first-enrollment mutations run before any opaque session exists, so the
// session-bound CSRF cookie cannot be present yet. The BFF protects these endpoints with
// strict same-origin checks plus the WebAuthn ceremony instead of CSRF validation.
const PRE_SESSION_MUTATION_PATHS = new Set([
  '/api/admin/auth/begin',
  '/api/admin/auth/finish',
  '/api/admin/passkeys/enroll/begin',
  '/api/admin/passkeys/enroll/finish',
]);

async function parseJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let payload: any;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw new AdminApiError('伺服器回應格式無效', 'UPSTREAM_UNAVAILABLE', response.status);
  }
  if (!response.ok || payload?.ok !== true || !Object.hasOwn(payload, 'data')) {
    const error = payload?.error;
    const apiError = new AdminApiError(
      typeof error === 'string' ? error : error?.message || payload?.message || `${response.status} ${response.statusText}`,
      error?.code || 'UPSTREAM_UNAVAILABLE',
      response.status,
      payload?.meta?.requestId || response.headers.get('x-admin-request-id') || undefined,
      error?.retryAfterSeconds,
    );
    throw apiError;
  }
  return payload as T;
}

export async function request<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD') {
    const token = csrfToken();
    if (!token && !PRE_SESSION_MUTATION_PATHS.has(path)) {
      throw new AdminApiError('管理員 CSRF session 已失效', 'CSRF_REJECTED', 403);
    }
    if (token) headers['X-Admin-CSRF'] = token;
  }
  const preSession = PRE_SESSION_MUTATION_PATHS.has(path) || (path === '/api/admin/session' && method === 'GET');
  return withAdminResponse(path, {
    method, headers, signal: options.signal,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }, parseJson<T>, preSession);
}

function sessionFrom(data: any, afterPasskey = false): AdminSession {
  // The original auth/finish endpoints return no authMethod. GET /session
  // must supply it. Never invent an actor for a partial or empty response.
  const authMethod = afterPasskey && data?.authMethod === undefined ? 'passphrase+passkey' : data?.authMethod;
  if (typeof data?.actor !== 'string' || !data.actor.trim() || authMethod !== 'passphrase+passkey'
    || typeof data.idleExpiresAt !== 'string' || typeof data.absoluteExpiresAt !== 'string'
    || !Number.isFinite(Date.parse(data.idleExpiresAt)) || !Number.isFinite(Date.parse(data.absoluteExpiresAt))
    || Date.parse(data.idleExpiresAt) > Date.parse(data.absoluteExpiresAt)) {
    throw new AdminApiError('管理員工作階段資料不完整', 'INVALID_SESSION', 502);
  }
  if (Date.parse(data.idleExpiresAt) <= Date.now()) {
    throw new AdminApiError('管理員工作階段已過期', 'UNAUTHORIZED', 401);
  }
  return { adminSubject: data.actor, authMethod, idleExpiresAt: data.idleExpiresAt, absoluteExpiresAt: data.absoluteExpiresAt };
}

export async function currentSession(signal?: AbortSignal): Promise<AdminSession | null> {
  clearSession();
  try {
    const payload = await request<{ data: any }>('/api/admin/session', { signal });
    return sessionFrom(payload.data);
  } catch (error) {
    if (error instanceof AdminApiError && error.status === 401) return null;
    throw error;
  }
}

export function clearSession() {
  try { window.sessionStorage.removeItem(LEGACY_SESSION_KEY); } catch { /* Storage may be disabled. */ }
}

export async function logoutAdmin(): Promise<void> {
  const { data } = await request<{ data: { revoked?: boolean } }>('/api/admin/session', { method: 'DELETE' });
  if (data?.revoked !== true) throw new AdminApiError('未能確認登出狀態', 'UPSTREAM_UNAVAILABLE', 502);
  clearSession();
}

export async function loginAdmin(passphrase: string): Promise<AdminSession> {
  const begin = await request<{ data: { flowId: string; options: any } }>('/api/admin/auth/begin', {
    method: 'POST',
    body: { passphrase },
  });
  const response = await runWebAuthnCeremony(() => startAuthentication({ optionsJSON: begin.data.options }));
  const finish = await request<{ data: any }>('/api/admin/auth/finish', {
    method: 'POST',
    body: { flowId: begin.data.flowId, response },
  });
  return sessionFrom(finish.data, true);
}

export async function enrollBossPasskey(
  passphrase: string,
  bootstrapSecret: string,
  label: string,
): Promise<AdminSession> {
  const begin = await request<{ data: { flowId: string; options: any } }>('/api/admin/passkeys/enroll/begin', {
    method: 'POST',
    body: { passphrase, bootstrapSecret },
  });
  const response = await runWebAuthnCeremony(() => startRegistration({ optionsJSON: begin.data.options }));
  const finish = await request<{ data: any }>('/api/admin/passkeys/enroll/finish', {
    method: 'POST',
    body: { flowId: begin.data.flowId, bootstrapSecret, label, response },
  });
  return sessionFrom(finish.data, true);
}

export type AdminPasskey = {
  id: string;
  label: string;
  deviceType: string;
  backedUp: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
  removal?: { selector: string; setHash: string; action: string; targetHash: string; previewHash: string };
};

export type AdminPasskeyState = {
  credentials: AdminPasskey[];
  count: number;
  max: number;
  context: { action: string; targetHash: string; previewHash: string };
};

export async function listAdminPasskeys(): Promise<AdminPasskeyState> {
  const payload = await request<{ data: AdminPasskeyState }>('/api/admin/passkeys');
  return payload.data;
}

export async function addBossPasskey(passphrase: string, label: string): Promise<AdminPasskey> {
  const state = await listAdminPasskeys();
  if (state.count < 1 || state.count >= state.max) {
    throw new AdminApiError('備用 passkey enrollment 暫時不可用', 'PROTECTED_TARGET', 403);
  }
  const grant = await reauthenticateAdmin(passphrase, state.context);
  const begin = await request<{ data: { flowId: string; options: any } }>('/api/admin/passkeys/add/begin', {
    method: 'POST',
    body: { grantId: grant.grantId },
  });
  const response = await runWebAuthnCeremony(() => startRegistration({ optionsJSON: begin.data.options }));
  const finish = await request<{ data: { credential: AdminPasskey } }>('/api/admin/passkeys/add/finish', {
    method: 'POST',
    body: { flowId: begin.data.flowId, label, response },
  });
  return finish.data.credential;
}

export type AdminPasskeyRemovalPreview = {
  selector: string;
  setHash: string;
  count: number;
  remainingCount: number;
  target: Omit<AdminPasskey, 'removal'>;
  context: { action: string; targetHash: string; previewHash: string };
};

export async function previewBossPasskeyRemoval(
  removal: NonNullable<AdminPasskey['removal']>,
): Promise<AdminPasskeyRemovalPreview> {
  const payload = await request<{ data: AdminPasskeyRemovalPreview }>('/api/admin/passkeys/remove/preview', {
    method: 'POST',
    body: { selector: removal.selector, setHash: removal.setHash },
  });
  return payload.data;
}

export async function removeBossPasskey(
  passphrase: string,
  preview: AdminPasskeyRemovalPreview,
): Promise<void> {
  const grant = await reauthenticateAdmin(passphrase, preview.context);
  await request('/api/admin/passkeys/remove/commit', {
    method: 'POST',
    body: { selector: preview.selector, setHash: preview.setHash, grantId: grant.grantId },
  });
  clearSession();
}

export async function reauthenticateAdmin(
  passphrase: string,
  context: { action: string; targetHash: string; previewHash: string },
): Promise<{ grantId: string; expiresAt: string }> {
  const begin = await request<{ data: { flowId: string; options: any } }>('/api/admin/reauth/begin', {
    method: 'POST',
    body: { passphrase, ...context },
  });
  const response = await runWebAuthnCeremony(() => startAuthentication({ optionsJSON: begin.data.options }));
  const finish = await request<{ data: { grantId: string; expiresAt: string } }>('/api/admin/reauth/finish', {
    method: 'POST',
    body: { flowId: begin.data.flowId, response },
  });
  return finish.data;
}
