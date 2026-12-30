import { useEffect, useState } from "react";
import { adminScope, onAdminBoundary, withAdminResponse } from "./adminBoundary";
import { readAdminPhoto } from "../../shared/adminPhoto.js";

type Entry = {
  controller: AbortController;
  result: Promise<string>;
  url?: string;
  bytes: number;
  created: number;
};

const cache = new Map<string, Entry>();
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_AGE = 5 * 60_000;

function release(id: string, entry: Entry) {
  if (cache.get(id) !== entry) return;
  cache.delete(id);
  entry.controller.abort();
  if (entry.url) URL.revokeObjectURL(entry.url);
}

function evict() {
  let bytes = 0, pending = 0, size = 0;
  for (const [id, entry] of [...cache].reverse()) {
    if (size >= 40 || bytes + entry.bytes > MAX_BYTES || (!entry.url && pending >= 4)) {
      release(id, entry);
    } else {
      size++;
      bytes += entry.bytes;
      if (!entry.url) pending++;
    }
  }
}

export function loadReceiptPhoto(receiptId: string): Promise<string> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(receiptId)) {
    return Promise.reject(new Error("Invalid receipt id"));
  }
  const existing = cache.get(receiptId);
  if (existing && Date.now() - existing.created < MAX_AGE) {
    cache.delete(receiptId);
    cache.set(receiptId, existing);
    return existing.result;
  }
  if (existing) release(receiptId, existing);
  const controller = new AbortController();
  const scope = adminScope();
  const result = withAdminResponse("/api/admin/receipts/" + receiptId + "/photo", {
    signal: controller.signal, headers: { Accept: "image/*" },
  }, readAdminPhoto).then(({ type, bytes }) => {
    scope.throwIfAborted();
    controller.signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    entry.url = url;
    entry.bytes = bytes.byteLength;
    evict();
    controller.signal.throwIfAborted();
    return url;
  });
  const entry: Entry = { controller, result, bytes: 0, created: Date.now() };
  cache.set(receiptId, entry);
  result.catch(() => release(receiptId, entry));
  evict();
  return result;
}

/** Fetch only after an explicit open, not on hover: every load is audited. */
export function prefetchReceiptPhoto(receiptId: string) {
  void loadReceiptPhoto(receiptId).catch(() => undefined);
}

export function clearReceiptPhotoCache() {
  for (const [id, entry] of cache) release(id, entry);
}
onAdminBoundary(clearReceiptPhotoCache);

type View = { receiptId: string; attempt: number; url: string | null; error: boolean };

export function useReceiptPhoto(receiptId: string, enabled: boolean, attempt: number) {
  const [state, setState] = useState<View | null>(null);
  const scope = adminScope();
  useEffect(() => {
    setState(null);
    if (!enabled || !receiptId) return;
    let active = true;
    loadReceiptPhoto(receiptId)
      .then((url) => {
        if (active && !scope.aborted) setState({ receiptId, attempt, url, error: false });
      })
      .catch(() => {
        if (active && !scope.aborted) setState({ receiptId, attempt, url: null, error: true });
      });
    return () => { active = false; };
  }, [receiptId, enabled, attempt, scope]);
  const current = enabled && state?.receiptId === receiptId && state.attempt === attempt ? state : null;
  const url = current?.url && cache.get(receiptId)?.url === current.url ? current.url : null;
  return {
    url,
    error: !!current?.error,
    onError: () => {
      const entry = cache.get(receiptId);
      if (url && entry?.url === url && !scope.aborted) {
        release(receiptId, entry);
        setState({ receiptId, attempt, url: null, error: true });
      }
    },
  };
}
