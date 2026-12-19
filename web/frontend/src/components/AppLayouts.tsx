/**
 * Layout components splitting the application shell into dedicated authentication
 * and authenticated workspace environments, plus the initial session loading state.
 */
import { Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import {
  GearSixIcon,
  ImagesIcon,
  PlusIcon,
  SignOutIcon,
  SquaresFourIcon,
  StackIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useAuth } from "../context/AuthContext";
import { Banner } from "./ui/Banner";
import { SyncStatus } from "./SyncStatus";
import { ThemeToggle } from "./ui/ThemeToggle";
import { BATCH_SYNC_MS, STATS_SYNC_MS, useSyncStatus } from "../sync";

/**
 * Shared brand mark and wordmark rendered across auth and workspace shells.
 */
function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true" />
      <span className="brand-wordmark">
        Redact<span>Funnel</span>
      </span>
    </div>
  );
}

function topbarMeta(pathname: string): { title: string; subtitle: string; syncIntervalMs: number | null } {
  if (/^\/batches\/[^/]+\/rerun$/.test(pathname)) {
    return { title: "Rerun batch", subtitle: "Rerun a batch with different configs", syncIntervalMs: null };
  }
  if (pathname === "/batches/new") {
    return {
      title: "Create a batch",
      subtitle: "Configure redaction once. Workers handle the rest asynchronously.",
      syncIntervalMs: null,
    };
  }
  if (pathname === "/library") {
    return {
      title: "Media library",
      subtitle: "Manage stored originals, completed results, and account storage.",
      syncIntervalMs: null,
    };
  }
  if (pathname === "/settings") {
    return { title: "Settings", subtitle: "Manage your password and account.", syncIntervalMs: null };
  }
  if (/^\/batches\/[^/]+$/.test(pathname)) {
    return { title: "Batch review", subtitle: "", syncIntervalMs: BATCH_SYNC_MS };
  }
  return {
    title: "Your workspace",
    subtitle: "Monitor processing and review protected media in one place.",
    syncIntervalMs: pathname === "/" ? STATS_SYNC_MS : null,
  };
}

/**
 * Topbar header component reflecting the active view's context and sync telemetry.
 * Keeps batch name out of h1 and hides the subtitle when empty.
 */
function Topbar() {
  const location = useLocation();
  const syncStatus = useSyncStatus();
  const { title, subtitle, syncIntervalMs } = topbarMeta(location.pathname);

  return (
    <header className="topbar">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      <div className="topbar-actions">
        {syncIntervalMs !== null && (syncStatus === "connecting" || syncStatus === "ok") && (
          <span className="last-sync">{`Live sync · ${syncIntervalMs / 1000}s`}</span>
        )}
      </div>
    </header>
  );
}

interface SidebarProps {
  activeBatchId: string | null;
}

/**
 * Sidebar navigation hosting main route links and pinned user footer.
 */
function Sidebar({ activeBatchId }: SidebarProps) {
  const { user, signOut } = useAuth();

  return (
    <aside className="sidebar">
      <Brand />
      <nav>
        <NavLink
          to="/"
          end
          title="Overview"
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`.trim()}
        >
          <SquaresFourIcon aria-hidden /> <span>Overview</span>
        </NavLink>
        <NavLink
          to="/library"
          title="Library"
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`.trim()}
        >
          <ImagesIcon aria-hidden /> <span>Library</span>
        </NavLink>
        <NavLink
          to="/batches/new"
          title="New batch"
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`.trim()}
        >
          <PlusIcon aria-hidden /> <span>New batch</span>
        </NavLink>
        <NavLink
          to="/settings"
          title="Settings"
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`.trim()}
        >
          <GearSixIcon aria-hidden /> <span>Settings</span>
        </NavLink>
        {activeBatchId && (
          <NavLink
            to={`/batches/${activeBatchId}`}
            title="Batch details"
            className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`.trim()}
          >
            <StackIcon aria-hidden /> <span>Batch details</span>
          </NavLink>
        )}
      </nav>
      <footer className="sidebar-footer">
        <div className="sidebar-divider" />
        <div className="sidebar-footer-row">
          {user && (
            <span className="user-name" title={user.username}>
              {user.username}
            </span>
          )}
          <ThemeToggle />
        </div>
        {user && (
          <button type="button" className="secondary-button" title={user.username} onClick={() => void signOut()}>
            <SignOutIcon aria-hidden />
            <span>Sign out</span>
          </button>
        )}
      </footer>
    </aside>
  );
}

/**
 * Layout wrapping authentication routes (/login, /register).
 * Redirects authenticated users to the workspace root to avoid dead ends,
 * and renders a standalone auth shell without sidebar, topbar, toast or sync indicators.
 */
export function AuthLayout() {
  const { status } = useAuth();

  if (status === "authenticated") {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="auth-shell">
      <div className="auth-theme-toggle">
        <ThemeToggle />
      </div>
      <Brand />
      <Outlet />
    </div>
  );
}

export interface WorkspaceLayoutProps {
  message: {
    text: string;
    variant: "success" | "error";
    id: number;
  } | null;
  onDismiss: () => void;
}

/**
 * Layout wrapping authenticated workspace routes.
 * Redirects unauthenticated visitors to /login, and hosts the sidebar,
 * topbar, contextual flash notices, and background sync indicator.
 */
export function WorkspaceLayout({ message, onDismiss }: WorkspaceLayoutProps) {
  const { status } = useAuth();
  const location = useLocation();

  if (status !== "authenticated") {
    return <Navigate to="/login" replace />;
  }

  const batchMatch = location.pathname.match(/^\/batches\/([^/]+)$/);
  const activeBatchId = batchMatch && batchMatch[1] !== "new" ? batchMatch[1] : null;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <Sidebar activeBatchId={activeBatchId} />
      <main id="main-content" tabIndex={-1} className="workspace">
        <Topbar />
        {/* Render overlay toast wrapper so transient confirmations take no layout space and avoid page jumps */}
        {message && (
          <div className="toast">
            <Banner variant={message.variant} role={message.variant === "error" ? "alert" : "status"}>
              <span>{message.text}</span>
              {message.variant === "error" && (
                <button type="button" className="icon-button" aria-label="Dismiss" onClick={onDismiss}>
                  <XIcon aria-hidden />
                </button>
              )}
            </Banner>
          </div>
        )}
        <SyncStatus />
        <Outlet />
      </main>
    </div>
  );
}

/**
 * Loading splash view displayed while determining authentication status.
 * Replaces the empty viewer placeholder with centered session status copy.
 */
export function SessionSplash() {
  return <div className="session-splash">Checking session…</div>;
}
