import { createContext, useMemo, type ReactNode } from 'react';
import type { PhotoReader } from '../private-photo';

export const PhotoAccess = createContext<PhotoReader | null>(null);

// Expose just a scoped read operation, not a session, URL cache or storage
// client. Changing account invalidates in-flight work in the photo viewer.
export function PhotoSession<T>({ session, read, children }: {
  session: T | null;
  read: (session: T, ...args: Parameters<PhotoReader>) => ReturnType<PhotoReader>;
  children: ReactNode;
}) {
  const access = useMemo<PhotoReader | null>(() => session
    ? (receipt, signal) => read(session, receipt, signal) : null, [session, read]);
  return <PhotoAccess.Provider value={access}>{children}</PhotoAccess.Provider>;
}
