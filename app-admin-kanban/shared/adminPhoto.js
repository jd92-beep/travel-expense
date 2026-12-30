// Isomorphic BFF/browser limit, matching the Admin Edge photo gate. This
// includes legacy HEIF records; new receipt storage has a smaller upload cap.
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPE = /^image\/(?:jpeg|png|webp|heic|heif)$/;

export function cancelBody(response) {
  void response.body?.cancel().catch(() => undefined);
}

/** Read at most the configured limit, including a chunked or stalled transfer. */
export async function readAdminPhoto(response, timeoutMs = 15_000) {
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const length = response.headers.get('content-length');
  if (!response.ok || !response.body || !PHOTO_TYPE.test(type)
    || (length !== null && (!/^\d+$/.test(length) || Number(length) <= 0 || Number(length) > MAX_PHOTO_BYTES))) {
    cancelBody(response);
    throw new Error('Invalid receipt photo response');
  }
  const reader = response.body.getReader();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, timeoutMs);
  try {
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (timedOut) throw new Error('Receipt photo timed out');
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PHOTO_BYTES) throw new Error('Receipt photo too large');
      chunks.push(value);
    }
    if (!size || (length && !response.headers.has('content-encoding') && size !== Number(length))) {
      throw new Error('Incomplete receipt photo');
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { type, bytes };
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
