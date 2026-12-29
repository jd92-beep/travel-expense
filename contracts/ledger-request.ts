// Bound the UI wait and release the timer on success and failure. Timeout does
// not imply server cancellation; mutation retries still use the same key.
export async function withTimeout<T>(promise: PromiseLike<T>, ms = 30_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timeout after ' + ms + 'ms')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Share only the successful initialization for a given account and page. A
// rejected first request must never prevent later syncs from trying again.
export function oncePerProfile<S extends { user: { id: string } }>(initialize: (session: S) => Promise<void>) {
  const pending = new Map<string, Promise<void>>();
  return (session: S): Promise<void> => {
    const userId = session.user.id;
    const existing = pending.get(userId);
    if (existing) return existing;
    const request = initialize(session).catch(error => {
      pending.delete(userId);
      throw error;
    });
    pending.set(userId, request);
    return request;
  };
}
