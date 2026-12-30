import { request } from "../adminApi";
import type { AdminEnvelope } from "../contracts/admin";

type QueryValue = string | number | boolean | null | undefined;

function buildQuery(values?: Record<string, QueryValue>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

export async function adminGet<T>(
  path: string,
  query?: Record<string, QueryValue>,
  signal?: AbortSignal,
): Promise<AdminEnvelope<T>> {
  return request<AdminEnvelope<T>>(`/api/admin${path}${buildQuery(query)}`, { signal });
}

export async function adminPost<T>(
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AdminEnvelope<T>> {
  return request<AdminEnvelope<T>>(`/api/admin${path}`, { method: "POST", body, signal });
}

export function queryFromSearchParams(
  searchParams: URLSearchParams,
  allowed: string[],
) {
  const query: Record<string, string> = {};
  for (const key of allowed) {
    const value = searchParams.get(key);
    if (value) query[key] = value;
  }
  return query;
}
