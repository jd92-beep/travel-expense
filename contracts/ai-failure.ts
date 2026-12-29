import { isQuotaOrRateLimitError, stopsProviderSwitch } from './ai-error-kind.mjs';
export { isQuotaOrRateLimitError };

function brokerFailure(status: number, statusText: string, payload: unknown, redact: (error: unknown) => string, maySwitch = false) {
  const data = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const quota = status === 429 || isQuotaOrRateLimitError(data);
  const info = [data.error, data.message].find(x => typeof x === 'string' && x.trim());
  const detail = info ? redact(info) : quota ? '已達用量或速率上限。' : redact(statusText || 'Request failed');
  const code = quota ? 429 : status;
  return Object.assign(new Error(detail.startsWith(code + ' ') ? detail : code + ' ' + detail), { status: code, maySwitch: !quota && maySwitch });
}

// Only AI calls use this parser. Keep the HTTP status even for an HTML or
// truncated error page. Non-JSON error text must not enter the ledger or UI.
export async function readAiResponse<T>(response: Response, redact: (error: unknown) => string): Promise<T> {
  const text = await response.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch {
    throw brokerFailure(response.status, response.statusText,
      isQuotaOrRateLimitError(text) ? { code: 429 } : {}, redact);
  }
  if (!response.ok || !data || typeof data !== 'object' || data.ok === false || data.error) {
    throw brokerFailure(response.status, response.statusText, data, redact, data?.ok === false && data.maySwitch === true);
  }
  // Some provider adapters wrap an error envelope in a nominal 200.
  // Only inspect explicit error fields, never a receipt amount, merchant or note.
  const result = data.data;
  if (typeof result === 'string' && !/^\s*[\[{]/.test(result) && isQuotaOrRateLimitError(result)) {
    throw brokerFailure(429, response.statusText, {}, redact);
  }
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const inner = result as Record<string, unknown>;
    if (inner.ok === false || inner.error || isQuotaOrRateLimitError(inner.status ?? inner.code)) {
      throw brokerFailure(response.status, response.statusText, inner, redact);
    }
  }
  return data as T;
}

// Uncertain delivery is not permission to bill the traveller twice. Only
// switch models on a known service rejection or a complete unusable result,
// never on auth, consent, quota, content rejection, network loss or timeout.
export function canTryNextModel(error: unknown) {
  if (isQuotaOrRateLimitError(error)) return false;
  if (error instanceof UnusableModelOutput) return true;
  const result = error as { status?: number; maySwitch?: boolean; modelResponse?: boolean; message?: string } | null;
  // A legacy broker translates even lost network responses into a 502.
  // Require its explicit classification before forwarding a second copy.
  return result?.modelResponse === true && result.maySwitch === true && [500, 502, 503].includes(Number(result.status))
    && !stopsProviderSwitch(result.message || '');
}

export class UnusableModelOutput extends Error {}
