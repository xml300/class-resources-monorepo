import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  Code2,
  GraduationCap,
  LogOut,
  PanelLeft,
  Presentation,
  Radio,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useDays } from "../context/DaysContext";
import { useWebRtcHost } from "../context/WebRtcHostContext";

export function Navbar() {
  const { authenticated, email, logout } = useAuth();
  const { days, activeDay, setActiveDayNumber } = useDays();
  const { status, connectedClients, panelOpen, setPanelOpen } = useWebRtcHost();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdminRoute = location.pathname.startsWith("/admin");
  const isRemoteRoute = location.pathname.startsWith("/remote");
  const isEditorRoute = location.pathname.startsWith("/editor");
  const isSlidesRoute = location.pathname.startsWith("/slides");
  const hasStudentSidebar =
    !isAdminRoute && !isRemoteRoute && !isEditorRoute && !isSlidesRoute;

  if (isRemoteRoute) return null;

  const handleLogout = async () => {
    await logout();
    navigate("/");
  };

  const toggleSidebar = () => {
    window.dispatchEvent(new CustomEvent("remote:toggle-sidebar"));
  };

  const activeIndex = activeDay
    ? days.findIndex((d) => d.id === activeDay.id)
    : -1;
  const prevDay = activeIndex > 0 ? days[activeIndex - 1] : null;
  const nextDay =
    activeIndex >= 0 && activeIndex < days.length - 1
      ? days[activeIndex + 1]
      : null;

  return (
    <header className="sticky top-0 z-30 w-full max-w-full overflow-x-clip border-b border-zinc-800/80 bg-zinc-950/95 backdrop-blur">
      <div className="flex h-14 w-full items-center justify-between gap-2 px-3 sm:px-5 lg:px-6">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
          {hasStudentSidebar && (
            <button
              type="button"
              onClick={toggleSidebar}
              title="Toggle contents"
              aria-label="Toggle contents sidebar"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800/80 hover:text-zinc-100"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
          )}

          <Link
            to={!isAdminRoute && activeDay ? `/?day=${activeDay.dayNumber}` : "/"}
            className="flex shrink-0 items-center gap-2 font-semibold text-zinc-100 transition hover:text-emerald-400"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-900/80 text-emerald-200">
              <GraduationCap className="h-4 w-4" />
            </div>
            <span className="hidden text-sm tracking-tight sm:inline">
              Class Resources
            </span>
          </Link>

          {!isAdminRoute && !isRemoteRoute && (
            <nav className="flex items-center gap-0.5 sm:ml-1">
              <Link
                to="/editor"
                title="Editor"
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition sm:px-2.5 ${
                  isEditorRoute
                    ? "bg-zinc-800/90 text-emerald-300"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                }`}
              >
                <Code2 className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">Editor</span>
              </Link>
              <Link
                to="/slides"
                title="Slides"
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition sm:px-2.5 ${
                  isSlidesRoute
                    ? "bg-zinc-800/90 text-amber-300"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                }`}
              >
                <Presentation className="h-4 w-4 shrink-0" />
                <span className="hidden sm:inline">Slides</span>
              </Link>
            </nav>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          {/* Flat inline day navigation on student view */}
          {!isAdminRoute && !isRemoteRoute && days.length > 0 && activeDay && (
            <nav
              aria-label="Day navigation"
              className="flex min-w-0 shrink-0 items-center gap-0.5"
            >
              <button
                type="button"
                disabled={!prevDay}
                onClick={() =>
                  prevDay && setActiveDayNumber(prevDay.dayNumber)
                }
                title={prevDay ? `Day ${prevDay.dayNumber}` : "First day"}
                className="flex h-8 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800/80 hover:text-zinc-100 disabled:opacity-25 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <select
                aria-label="Select class day"
                value={activeDay.dayNumber}
                onChange={(e) => setActiveDayNumber(Number(e.target.value))}
                className="h-8 max-w-[6.75rem] cursor-pointer appearance-none truncate rounded-lg bg-zinc-900 px-2.5 text-center text-xs font-medium text-emerald-300 transition hover:bg-zinc-800 focus:outline-none sm:max-w-[15rem] sm:px-3"
              >
                {days.map((day) => (
                  <option
                    key={day.id}
                    value={day.dayNumber}
                    className="bg-zinc-900 text-zinc-100"
                  >
                    Day {day.dayNumber} — {day.title}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={!nextDay}
                onClick={() =>
                  nextDay && setActiveDayNumber(nextDay.dayNumber)
                }
                title={nextDay ? `Day ${nextDay.dayNumber}` : "Last day"}
                className="flex h-8 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800/80 hover:text-zinc-100 disabled:opacity-25 disabled:hover:bg-transparent"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </nav>
          )}

          {/* WebRTC Remote Host Toggle */}
          {!isAdminRoute && !isRemoteRoute && (
            <button
              type="button"
              onClick={() => setPanelOpen(!panelOpen)}
              title="WebRTC Remote Control Host"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition lg:px-2.5 ${
                status === "hosting"
                  ? "bg-emerald-950/80 text-emerald-300"
                  : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
              }`}
            >
              <Radio
                className={`h-4 w-4 shrink-0 ${
                  status === "hosting" ? "animate-pulse text-emerald-400" : ""
                }`}
              />
              <span className="hidden lg:inline">
                {status === "hosting"
                  ? `Remote (${connectedClients})`
                  : "Remote"}
              </span>
            </button>
          )}

          {/* Admin route controls only */}
          {isAdminRoute && authenticated && (
            <nav className="flex items-center gap-2.5">
              <span className="hidden text-xs text-zinc-400 md:inline">
                {email}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </nav>
          )}
        </div>
      </div>
    </header>
  );
}
