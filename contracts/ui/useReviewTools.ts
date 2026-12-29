import { useState } from 'react';

// Presentation only. The lab never receives an identity or any privileges.
// Fixture previews are opt-in on the loopback dev server; no browser storage
// key can enable diagnostics or change production network behavior.
export function useReviewTools(maintainer: boolean, account: string) {
  const fixture = import.meta.env.DEV && typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) &&
    (window as Window & { __travel_review_fixture?: boolean }).__travel_review_fixture === true;
  const allowed = maintainer || fixture;
  const [access, setAccess] = useState({ account, taps: fixture ? 5 : 0 });
  if (access.account !== account || (!allowed && access.taps)) {
    setAccess({ account, taps: 0 });
  }
  const taps = access.account === account && allowed ? access.taps : 0;
  return {
    allowed, opened: taps === 5, taps,
    toggle() {
      if (allowed) setAccess({ account, taps: (taps + 1) % 6 });
    },
  };
}
