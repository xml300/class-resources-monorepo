import { useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import {
  CalendarDays,
  ExternalLink,
  GitPullRequest,
  Menu,
  Rocket,
  X,
} from "lucide-react";

const NAV_ITEMS = [
  {
    to: "/admin",
    label: "Class Days",
    icon: CalendarDays,
    isActive: (pathname: string) =>
      pathname === "/admin" || pathname.startsWith("/admin/days/"),
  },
  {
    to: "/admin/projects",
    label: "Mini Projects",
    icon: Rocket,
    isActive: (pathname: string) => pathname.startsWith("/admin/projects"),
  },
  {
    to: "/admin/prs",
    label: "Pull Requests",
    icon: GitPullRequest,
    isActive: (pathname: string) => pathname.startsWith("/admin/prs"),
  },
];

export function AdminLayout() {
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navContent = (
    <div className="flex h-full flex-col justify-between gap-6">
      <div className="space-y-1">
        <p className="mb-2 px-2.5 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
          Admin Console
        </p>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = item.isActive(location.pathname);
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition ${
                active
                  ? "bg-emerald-950/70 text-emerald-200 ring-1 ring-emerald-800/60"
                  : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? "text-emerald-400" : "text-zinc-500"
                }`}
              />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </div>

      <div className="space-y-1 border-t border-zinc-800/80 pt-3">
        <Link
          to="/editor"
          onClick={() => setMobileOpen(false)}
          className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-emerald-300"
        >
          <span>Open Editor</span>
          <ExternalLink className="h-3.5 w-3.5" />
        </Link>
        <Link
          to="/"
          onClick={() => setMobileOpen(false)}
          className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-emerald-300"
        >
          <span>View Student Site</span>
          <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  );

  return (
    <div className="relative flex min-h-[calc(100vh-4rem)] w-full max-w-full flex-col lg:flex-row">
      {/* Mobile Backdrop */}
      {mobileOpen && (
        <div
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-xs lg:hidden"
        />
      )}

      {/* Persistent Left Admin Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-60 max-w-[85vw] shrink-0 overflow-y-auto border-r border-zinc-800/80 bg-zinc-950 p-4 transition-transform duration-200 lg:static lg:z-auto lg:max-w-none lg:translate-x-0 lg:bg-zinc-900/40 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="mb-3 flex items-center justify-between border-b border-zinc-800 pb-3 lg:hidden">
          <span className="text-xs font-semibold tracking-wider text-zinc-300 uppercase">
            Admin Menu
          </span>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close admin menu"
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="lg:sticky lg:top-20">{navContent}</div>
      </aside>

      {/* Main Content */}
      <div className="min-w-0 max-w-full flex-1 px-4 py-6 sm:px-6 lg:px-8 xl:px-10">
        <div className="mb-4 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800"
          >
            <Menu className="h-4 w-4 text-emerald-400" />
            Admin Menu
          </button>
        </div>
        <Outlet />
      </div>
    </div>
  );
}
