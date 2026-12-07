import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Outlet } from "react-router-dom";
import { PanelLeftClose, X } from "lucide-react";

const SIDEBAR_COLLAPSED_KEY = "student-sidebar-collapsed";

function getInitialCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

interface StudentLayoutContextValue {
  portalTarget: HTMLDivElement | null;
  closeSidebar: () => void;
  collapseDesktopSidebar: () => void;
  registerSidebar: () => () => void;
}

const StudentLayoutContext = createContext<StudentLayoutContextValue>({
  portalTarget: null,
  closeSidebar: () => {},
  collapseDesktopSidebar: () => {},
  registerSidebar: () => () => {},
});

export function useStudentSidebar() {
  return useContext(StudentLayoutContext);
}

export function StudentSidebar({
  icon,
  title,
  badge,
  children,
}: {
  icon?: ReactNode;
  title: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  const { portalTarget, closeSidebar, collapseDesktopSidebar, registerSidebar } =
    useStudentSidebar();

  useEffect(() => registerSidebar(), [registerSidebar]);

  if (!portalTarget) return null;

  return createPortal(
    <div>
      <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-3">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h2 className="truncate text-xs font-semibold tracking-wider text-zinc-300 uppercase">
            {title}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {badge}
          <button
            type="button"
            onClick={collapseDesktopSidebar}
            title="Collapse sidebar"
            aria-label="Collapse contents sidebar"
            className="hidden rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 lg:inline-flex"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={closeSidebar}
            aria-label="Close contents sidebar"
            className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      {children}
    </div>,
    portalTarget
  );
}

export function StudentLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopCollapsed, setDesktopCollapsed] = useState(getInitialCollapsed);
  const [portalTarget, setPortalTarget] = useState<HTMLDivElement | null>(null);
  const [sidebarCount, setSidebarCount] = useState(0);

  const registerSidebar = useCallback(() => {
    setSidebarCount((c) => c + 1);
    return () => setSidebarCount((c) => Math.max(0, c - 1));
  }, []);

  const hasSidebar = sidebarCount > 0;
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  const setCollapsedPersisted = useCallback((collapsed: boolean) => {
    setDesktopCollapsed(collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const onRemoteToggle = () => {
      if (window.innerWidth >= 1024) {
        setDesktopCollapsed((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
          } catch {
            // ignore
          }
          return next;
        });
      } else {
        setSidebarOpen((prev) => !prev);
      }
    };
    window.addEventListener("remote:toggle-sidebar", onRemoteToggle);
    return () =>
      window.removeEventListener("remote:toggle-sidebar", onRemoteToggle);
  }, []);

  const collapseDesktopSidebar = useCallback(
    () => setCollapsedPersisted(true),
    [setCollapsedPersisted]
  );

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const prefetch = () => {
      void import("../lib/webcontainerRunner").catch(() => {});
    };
    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(prefetch, { timeout: 2000 });
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(prefetch, 1500);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  const hideDesktopSidebar = desktopCollapsed || !hasSidebar;

  const contextValue = useMemo(
    () => ({ portalTarget, closeSidebar, collapseDesktopSidebar, registerSidebar }),
    [portalTarget, closeSidebar, collapseDesktopSidebar, registerSidebar]
  );

  return (
    <StudentLayoutContext.Provider value={contextValue}>
      <div className="relative flex min-h-[calc(100vh-3.5rem)] w-full max-w-full flex-col lg:flex-row">
        {/* Mobile / Tablet Backdrop */}
        {sidebarOpen && hasSidebar && (
          <div
            onClick={closeSidebar}
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs lg:hidden"
          />
        )}

        {/* Shared Sticky Left Sidebar */}
        <aside
          aria-hidden={hideDesktopSidebar ? true : undefined}
          className={`fixed inset-y-0 left-0 z-40 w-72 max-w-[85vw] shrink-0 overflow-y-auto border-r border-zinc-800/80 bg-zinc-950 p-4 transition-all duration-200 ease-out lg:sticky lg:top-14 lg:z-auto lg:h-[calc(100vh-3.5rem)] lg:max-w-none lg:translate-x-0 lg:bg-zinc-900/30 ${
            sidebarOpen && hasSidebar ? "translate-x-0" : "-translate-x-full"
          } ${
            hideDesktopSidebar
              ? "lg:w-0 lg:overflow-hidden lg:border-r-0 lg:p-0 lg:opacity-0"
              : "lg:w-64 xl:w-72 lg:opacity-100"
          }`}
        >
          <div
            ref={setPortalTarget}
            className={
              hideDesktopSidebar ? "lg:pointer-events-none lg:invisible" : ""
            }
          />
        </aside>

        {/* Shared Fluid Main Content */}
        <div className="min-w-0 max-w-full flex-1 px-4 py-5 sm:px-6 lg:px-8 xl:px-10">
          <Outlet />
        </div>
      </div>
    </StudentLayoutContext.Provider>
  );
}
