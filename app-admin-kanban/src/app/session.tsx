import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router";
import { LoaderCircle, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { AdminApiError, clearSession, currentSession, logoutAdmin } from "../lib/adminApi";
import { adminActivity, adminScope, checkAdminExpiry, resetAdminBoundary } from "../lib/adminBoundary";
import type { AdminSession } from "../lib/types";

type SessionContextValue = {
  checking: boolean;
  sessionError: AdminApiError | null;
  logoutError: AdminApiError | null;
  loggingOut: boolean;
  session: AdminSession | null;
  retrySession: () => void;
  setSession: (session: AdminSession | null) => void;
  logout: () => Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function AdminSessionProvider(
  { children }: { children: React.ReactNode },
) {
  const [session, showSession] = useState<AdminSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [sessionError, setSessionError] = useState<AdminApiError | null>(null);
  const [logoutError, setLogoutError] = useState<AdminApiError | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const check = useRef<AbortController | null>(null);
  const logoutPending = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);

  const replace = useCallback((value: AdminSession | null) => {
    check.current?.abort();
    check.current = null;
    logoutPending.current = false;
    setLoggingOut(false);
    setSessionError(null);
    setLogoutError(null);
    setChecking(false);
    showSession(value);
    resetAdminBoundary(value);
  }, []);

  // Browser cookies are shared across tabs, in-memory queries are not.
  // Never send credentials or data across tabs, only invalidate stale views.
  const setSession = useCallback((value: AdminSession | null) => {
    replace(value);
    channel.current?.postMessage("invalidate");
  }, [replace]);

  const checkSession = useCallback(() => {
    check.current?.abort();
    const controller = new AbortController();
    check.current = controller;
    setChecking(true);
    setSessionError(null);
    void currentSession(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) replace(value);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        replace(null);
        setSessionError(error instanceof AdminApiError
          ? error
          : new AdminApiError("管理員驗證服務暫時不可用", "UPSTREAM_UNAVAILABLE", 503));
      });
  }, [replace]);

  useEffect(() => {
    const unauthorized = () => {
      clearSession();
      replace(null);
    };
    try {
      channel.current = new BroadcastChannel("travel-expense:admin:boundary");
      channel.current.onmessage = (event) => {
        if (event.data === "invalidate") unauthorized();
      };
    } catch { /* Some browsers block BroadcastChannel in private windows. */ }
    const hide = (event: PageTransitionEvent) => {
      if (event.persisted) unauthorized();
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) checkSession();
      else checkAdminExpiry();
    };
    const interaction = ["pointerdown", "keydown", "wheel", "touchstart"];
    for (const type of interaction) window.addEventListener(type, adminActivity, { passive: true, capture: true });
    window.addEventListener("admin:unauthorized", unauthorized);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", checkAdminExpiry);
    checkSession();
    return () => {
      check.current?.abort();
      channel.current?.close();
      channel.current = null;
      for (const type of interaction) window.removeEventListener(type, adminActivity, true);
      window.removeEventListener("admin:unauthorized", unauthorized);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", checkAdminExpiry);
      resetAdminBoundary(null);
    };
  }, [checkSession, replace]);

  const value = useMemo<SessionContextValue>(() => ({
    checking,
    sessionError,
    logoutError,
    loggingOut,
    session,
    retrySession: checkSession,
    setSession,
    logout: async () => {
      if (logoutPending.current || !session) return;
      logoutPending.current = true;
      setLoggingOut(true);
      const scope = adminScope();
      try {
        await logoutAdmin();
        if (!scope.aborted) setSession(null);
      } catch (error) {
        if (scope.aborted) return;
        logoutPending.current = false;
        setLoggingOut(false);
        setLogoutError(error instanceof AdminApiError
          ? error
          : new AdminApiError("未能確認登出狀態", "UPSTREAM_UNAVAILABLE", 503));
      }
    },
  }), [checkSession, checking, loggingOut, logoutError, session, sessionError, setSession]);

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useAdminSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("AdminSessionProvider is missing");
  return value;
}

export function SessionSplash() {
  return (
    <main className="session-splash" aria-live="polite">
      <ShieldCheck size={28} />
      <div>
        <h1>Travel Expense Admin Console</h1>
        <p>
          <LoaderCircle className="spin" size={16} /> 正在驗證管理員工作階段
        </p>
      </div>
    </main>
  );
}

export function SessionBoundaryError(
  { error, retry }: { error: AdminApiError; retry: () => void },
) {
  return (
    <main className="session-splash">
      <section className="session-boundary-error" role="alert">
        <ShieldAlert size={28} />
        <div>
          <h1>管理員驗證服務暫時不可用</h1>
          <p>Console 已 fail closed；服務恢復前唔會顯示資料或接受操作。</p>
          <code>{error.code} · {error.requestId || "no-request-id"}</code>
          <button className="button secondary" type="button" onClick={retry}>
            <RefreshCw size={16} />重新檢查
          </button>
        </div>
      </section>
    </main>
  );
}

export function RequireAdminSession(
  { children }: { children: React.ReactNode },
) {
  const { checking, retrySession, session, sessionError } = useAdminSession();
  const location = useLocation();
  if (checking) return <SessionSplash />;
  if (sessionError) return <SessionBoundaryError error={sessionError} retry={retrySession} />;
  if (!session) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  }
  return children;
}
