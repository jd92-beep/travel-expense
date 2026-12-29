import { removeDeviceEntry } from '../../../contracts/device-clearance';

const TRUST_KEY = 'travel-expense-react:device-trust:v1';
export const FLAG_ONLY_SESSION = 'travel-expense-react:device-trust:flag-only:v1';

type DeviceTrustMeta = {
  ok?: boolean;
  exp?: number;
  /** Bound to the local crypto device id when available — a flag-only forgery without a matching key is rejected. */
  deviceId?: string | null;
};

export function hasDeviceTrust(): boolean {
  try {
    const raw = localStorage.getItem(TRUST_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as DeviceTrustMeta;
    return !!parsed.ok && Number(parsed.exp) > Date.now();
  } catch {
    return false;
  }
}

export function loadDeviceTrustMeta(): DeviceTrustMeta | null {
  try {
    const raw = localStorage.getItem(TRUST_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as DeviceTrustMeta;
  } catch {
    return null;
  }
}

export function setDeviceTrust(deviceId?: string | null): void {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 365;
  try {
    localStorage.setItem(TRUST_KEY, JSON.stringify({ ok: true, exp, deviceId: deviceId || null }));
  } catch {
    // Quota/private-mode: trust is best-effort — never throw into the unlock flow.
  }
}

export function clearDeviceTrust(strict = false): void {
  removeDeviceEntry(TRUST_KEY, strict);
  if (strict) {
    sessionStorage.removeItem(FLAG_ONLY_SESSION);
    if (sessionStorage.getItem(FLAG_ONLY_SESSION) !== null) throw new Error('Device clearance incomplete');
  }
}
