import { APP_VERSION } from "../lib/version";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  Bot,
  Database,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  ScrollText,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  NavLink,
  ScrollRestoration,
  useLocation,
  useNavigate,
} from "react-router";
import { useAdminSession } from "./session";
import { prefetchDefaultWorkspaceReads, warmRouteChunks } from "./defaultWorkspacePrefetch";
import { adminGet } from "../lib/api/adminClient";
import type { OperationListData } from "../lib/contracts/admin";
import {
  formatDateTime,
  StatusBadge,
} from "../components/primitives/ConsolePrimitives";
import { PasskeyManagerDialog } from "../features/system/PasskeyManagerDialog";
import { RouteTransition } from "../components/fx/RouteTransition";
import { ToastProvider } from "../components/primitives/Toaster";
import { useEffectsTier } from "../lib/performance";
import { useAdminWritePolicy } from "../lib/writePolicy";

const WRITE_BANNER_KEY = "admin-write-policy-banner-dismissed";

function readDismissed() {
  try {
    return window.sessionStorage.getItem(WRITE_BANNER_KEY) || "";
  } catch {
    return "";
  }
}

/**
 * Production normally runs ADMIN_WRITE_MODE=provider_probe_only, which silently
 * greys out every amend/trash/member button. Say so once, globally, with the
 * exact switch, instead of leaving operators to hover each disabled control.
 */
function WritePolicyBanner() {
  const policy = useAdminWritePolicy();
  const [dismissed, setDismissed] = useState(readDismissed);
  const status = policy.policy.status;
  if (policy.loading || status === "allowlisted" || dismissed === status) return null;
  return (
    <div className="write-policy-banner" role="status">
      <ShieldCheck size={18} />
      <div>
        <strong>
          {status === "provider_probe_only"
            ? "目前只允許 AI provider probe：修改收據、行程、行程表、成員等寫入已停用"
            : policy.error
            ? "未能讀取寫入政策，寫入操作暫時停用（fail closed）"
            : "Console 目前為唯讀：所有寫入操作已停用"}
        </strong>
        <p>
          讀取所有資料不受影響。要開放修改，需要將 Edge secret <code>ADMIN_WRITE_MODE</code>{" "}
          設為 <code>allowlisted</code>（用戶永久刪除另需 <code>ADMIN_ALLOW_R3_USER_PURGE=true</code>），
          再經 protected workflow 重新部署；每項修改仍需通行片語 + passkey step-up。
        </p>
      </div>
      <button
        className="button secondary"
        type="button"
        onClick={() => {
          try {
            window.sessionStorage.setItem(WRITE_BANNER_KEY, status);
          } catch {
            // Storage blocked: dismiss for this render tree only.
          }
          setDismissed(status);
        }}
      >
        知道了
      </button>
    </div>
  );
}

const PRIMARY_NAV = [
  { to: "/overview", match: "/overview", label: "總覽", icon: LayoutDashboard },
  { to: "/data/accounts", match: "/data", label: "資料", icon: Database },
  { to: "/reliability/incidents", match: "/reliability", label: "可靠性", icon: ShieldCheck },
  { to: "/system/providers", match: "/system", label: "AI 與系統", icon: Bot },
  { to: "/audit", match: "/audit", label: "審計紀錄", icon: ScrollText },
];

const MOBILE_NAV = PRIMARY_NAV.slice(0, 3);
const ENVIRONMENT = String(
  import.meta.env.VITE_ADMIN_ENVIRONMENT || (import.meta.env.DEV ? "LOCAL" : "UNVERIFIED"),
).toUpperCase();
const ENVIRONMENT_CLASS = `environment-${ENVIRONMENT.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

function Navigation({ close, surface }: { close?: () => void; surface: "sidebar" | "drawer" }) {
  const { pathname } = useLocation();
  const tier = useEffectsTier();
  // Two Navigation instances (desktop sidebar + mobile drawer) are always mounted at once —
  // CSS just hides whichever isn't the current viewport's surface. Each surface gets its own
  // single pill; the active item's index positions it via a CSS custom property and the
  // transform transition flies it between rows (ex-layoutId, see .nav-active-pill).
  const activeIndex = PRIMARY_NAV.findIndex(
    (item) => pathname === item.match || pathname.startsWith(`${item.match}/`),
  );
  return (
    <nav className="primary-nav" aria-label="主要導覽">
      {PRIMARY_NAV.map((item) => {
        const Icon = item.icon;
        const active = pathname === item.match || pathname.startsWith(`${item.match}/`);
        return (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={close}
            aria-current={active ? "page" : undefined}
            className={active ? "nav-link active" : "nav-link"}
          >
            <Icon size={18} />
            <span>{item.label}</span>
          </NavLink>
        );
      })}
      {tier !== "lite" && activeIndex >= 0 && (
        <span
          className="nav-active-pill"
          aria-hidden="true"
          style={{ "--nav-active-index": activeIndex } as CSSProperties}
        />
      )}
    </nav>
  );
}

export function AdminShell() {
  const { session, logout, logoutError, loggingOut } = useAdminSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [passkeysOpen, setPasskeysOpen] = useState(false);
  const [search, setSearch] = useState("");
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerDialogRef = useRef<HTMLDialogElement>(null);
  const activityButtonRef = useRef<HTMLButtonElement>(null);
  const passkeyButtonRef = useRef<HTMLButtonElement>(null);
  const activityDialogRef = useRef<HTMLDialogElement>(null);
  const prefetchStartedRef = useRef(false);
  const operations = useQuery({
    queryKey: ["admin", "operations", "activity"],
    queryFn: ({ signal }) =>
      adminGet<OperationListData>(
        "/operations",
        { status: "all", limit: 20 },
        signal,
      ),
    refetchInterval: (query) =>
      query.state.data?.data.items.some((operation) =>
          ["previewed", "authorized", "queued", "executing", "compensating", "outcome_unknown"]
            .includes(operation.status)
        )
        ? 10_000
        : false,
    staleTime: 10_000,
  });
  const operationItems = operations.data?.data.items ?? [];
  const activeCount = operationItems.filter((operation) =>
    ["previewed", "authorized", "queued", "executing", "compensating", "outcome_unknown"]
      .includes(operation.status)
  ).length;
  const canRecheckOperation = (status: string) =>
    ["previewed", "authorized", "queued", "executing", "compensating", "outcome_unknown"].includes(status);

  useEffect(() => {
    setDrawerOpen(false);
    setActivityOpen(false);
    setPasskeysOpen(false);
    const frame = requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>("#main-content h1");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname]);

  useEffect(() => {
    // Keep the top-bar field in sync with the query actually shown on /search.
    if (location.pathname === "/search") {
      setSearch(new URLSearchParams(location.search).get("q") || "");
    }
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!session || prefetchStartedRef.current) return;
    prefetchStartedRef.current = true;
    void prefetchDefaultWorkspaceReads(location.pathname);
    warmRouteChunks();
  }, [location.pathname, session]);

  useEffect(() => {
    if (activityOpen) void operations.refetch();
  }, [activityOpen, operations.refetch]);

  useEffect(() => {
    const dialog = drawerDialogRef.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) dialog.showModal();
    if (!drawerOpen && dialog.open) dialog.close();
  }, [drawerOpen]);

  useEffect(() => {
    const openActivity = () => setActivityOpen(true);
    window.addEventListener("admin:activity-open", openActivity);
    return () => window.removeEventListener("admin:activity-open", openActivity);
  }, []);

  useEffect(() => {
    // Global search shortcut: "/" or Cmd/Ctrl+K focuses the input. Ignored
    // while typing in a field or when a modal dialog owns the top layer.
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable='true'], dialog")
      ) {
        return;
      }
      const slash = event.key === "/" && !event.metaKey && !event.ctrlKey &&
        !event.altKey;
      const commandK = (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k";
      if (!slash && !commandK) return;
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const dialog = activityDialogRef.current;
    if (!dialog) return;
    if (activityOpen && !dialog.open) dialog.showModal();
    if (!activityOpen && dialog.open) dialog.close();
  }, [activityOpen]);

  return (
    <ToastProvider>
      <div className="admin-shell">
      <div className="admin-atmosphere-turing" aria-hidden="true" />
      <aside className="sidebar">
        <div className="product-lockup">
          <span className="product-icon">
            <Activity size={21} />
          </span>
          <span>
            <strong>Travel Expense</strong>
            <small>Admin Console · {APP_VERSION}</small>
          </span>
        </div>
        <Navigation surface="sidebar" />
        <div className="sidebar-foot" data-augmented-ui="tl-clip br-clip border">
          <span className={`environment-badge ${ENVIRONMENT_CLASS}`}>
            <i />{ENVIRONMENT}
          </span>
          <span>Shared Cloud · Compact · Android</span>
        </div>
      </aside>

      <dialog
        ref={drawerDialogRef}
        className="mobile-drawer"
        aria-label="主要導覽選單"
        onCancel={(event) => {
          event.preventDefault();
          setDrawerOpen(false);
        }}
        onClose={() => {
          setDrawerOpen(false);
          menuButtonRef.current?.focus();
        }}
      >
        <div className="drawer-head">
          <strong>Travel Expense</strong>
          <button
            className="icon-button activity-trigger"
            type="button"
            title="關閉"
            aria-label="關閉導覽"
            onClick={() => setDrawerOpen(false)}
          >
            <X size={20} />
          </button>
        </div>
        <Navigation close={() => setDrawerOpen(false)} surface="drawer" />
      </dialog>

      <div className="shell-main">
        <header className="app-bar">
          <button
            ref={menuButtonRef}
            className="icon-button mobile-menu"
            type="button"
            title="導覽"
            aria-label="開啟導覽"
            onClick={() => setDrawerOpen(true)}
          >
            <Menu size={20} />
          </button>
          <form
            className="global-search hud-corners"
            onSubmit={(event) => {
              event.preventDefault();
              const q = search.trim();
              if (q) {
                navigate(`/search?q=${encodeURIComponent(q)}`);
                searchInputRef.current?.blur();
              }
            }}
          >
            <Search size={17} />
            <label className="sr-only" htmlFor="admin-global-search">
              搜尋帳戶、行程或收據
            </label>
            <input
              ref={searchInputRef}
              id="admin-global-search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜尋名稱、email、商戶或 UUID（/ 或 ⌘K）"
              autoComplete="off"
            />
          </form>
          <span className={`top-environment ${ENVIRONMENT_CLASS}`}>
            <i />{ENVIRONMENT}
          </span>
          <button
            ref={activityButtonRef}
            className="icon-button activity-trigger"
            type="button"
            title="操作中心"
            aria-label="開啟操作中心"
            aria-expanded={activityOpen}
            onClick={() => setActivityOpen((value) => !value)}
          >
            <Bell size={18} />
            {activeCount > 0 && (
              <span className="activity-badge-ping" aria-label={`${activeCount} 個執行中操作`}>
                {activeCount}
              </span>
            )}
          </button>
          <div className="session-summary">
            <span>
              <strong>{session?.adminSubject || "Boss"}</strong>
              <small>{session?.authMethod || "passphrase+passkey"}</small>
            </span>
            <button
              ref={passkeyButtonRef}
              className="icon-button"
              type="button"
              title="管理 Boss passkeys"
              aria-label="管理 Boss passkeys"
              aria-expanded={passkeysOpen}
              onClick={() => setPasskeysOpen(true)}
            >
              <KeyRound size={18} />
            </button>
            <button
              className="icon-button"
              type="button"
              title="登出"
              aria-label="登出管理員"
              disabled={loggingOut}
              onClick={() => void logout()}
            >
              <LogOut size={18} />
            </button>
          </div>
        </header>

        {logoutError && (
          <div className="logout-error" role="alert">
            <span>{logoutError.message}；為保障 session，尚未清除。</span>
            <button className="button secondary" type="button" disabled={loggingOut} onClick={() => void logout()}>
              重試登出
            </button>
          </div>
        )}

        <dialog
          ref={activityDialogRef}
          className="activity-center"
          aria-label="操作中心"
          onCancel={(event) => {
            event.preventDefault();
            setActivityOpen(false);
          }}
          onClose={() => {
            setActivityOpen(false);
            activityButtonRef.current?.focus();
          }}
        >
            <header>
              <strong>操作中心</strong>
              <button
                className="icon-button"
                type="button"
                title="關閉"
                aria-label="關閉操作中心"
                onClick={() =>
                  setActivityOpen(false)}
              >
                <X size={18} />
              </button>
            </header>
            {operations.isLoading
              ? (
                <div className="state-panel">
                  <Activity className="spin" size={22} />
                  <strong>載入操作狀態</strong>
                </div>
              )
              : operations.isError
              ? (
                <div className="state-panel state-error" role="alert">
                  <strong>未能載入操作狀態</strong>
                  <button className="button secondary" type="button" onClick={() => void operations.refetch()}>
                    重試
                  </button>
                </div>
              )
              : operationItems.length === 0
              ? (
                <div className="state-panel state-empty">
                  <Activity size={22} />
                  <strong>目前沒有管理員操作</strong>
                  <p>新操作會喺呢度顯示 server 驗證狀態。</p>
                </div>
              )
              : (
                <ol className="activity-operation-list">
                  {operationItems.map((operation) => (
                    <li key={operation.id}>
                      <div>
                        <strong>{operation.preview.title || operation.action}</strong>
                        <small>
                          {operation.targetType} · {operation.targetHash.slice(0, 10)}
                        </small>
                        {operation.error && <p>{operation.error.message}</p>}
                      </div>
                      <div>
                        <StatusBadge value={operation.status} />
                        <time>{formatDateTime(operation.updatedAt)}</time>
                        {canRecheckOperation(operation.status) && (
                          <button
                            className="button secondary"
                            type="button"
                            disabled={operations.isFetching}
                            aria-label={`重新檢查操作 ${operation.id.slice(0, 8)}`}
                            onClick={() => void operations.refetch()}
                          >
                            重新檢查
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
        </dialog>

        <PasskeyManagerDialog
          open={passkeysOpen}
          onClose={() => setPasskeysOpen(false)}
          restoreFocus={() => passkeyButtonRef.current?.focus()}
        />

        <main className="workspace" id="main-content">
          <WritePolicyBanner />
          <RouteTransition />
        </main>
      </div>

      <nav className="mobile-bottom-nav" aria-label="流動版主要導覽">
        {MOBILE_NAV.map((item) => {
          const Icon = item.icon;
          const active = location.pathname === item.match ||
            location.pathname.startsWith(`${item.match}/`);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              aria-current={active ? "page" : undefined}
              className={active ? "active" : ""}
            >
              <Icon size={19} />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          aria-expanded={drawerOpen}
          aria-label="開啟更多導覽"
          onClick={() => setDrawerOpen(true)}
        >
          <Menu size={19} />
          <span>更多</span>
        </button>
      </nav>
      <ScrollRestoration />
      </div>
    </ToastProvider>
  );
}
