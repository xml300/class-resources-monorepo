import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  LogOut,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useDays } from "../context/DaysContext";

export function Navbar() {
  const { authenticated, email, logout } = useAuth();
  const { days, activeDay, setActiveDayNumber } = useDays();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdminRoute = location.pathname.startsWith("/admin");

  const handleLogout = async () => {
    await logout();
    navigate("/");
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
    <header className="sticky top-0 z-30 w-full max-w-full overflow-x-clip border-b border-zinc-800/90 bg-zinc-950/90 backdrop-blur">
        <div className="flex h-16 w-full items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6 lg:px-8">
          <Link
            to={!isAdminRoute && activeDay ? `/?day=${activeDay.dayNumber}` : "/"}
            className="flex min-w-0 items-center gap-2 font-semibold text-zinc-100 transition hover:text-emerald-400 sm:gap-2.5"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-700/60 bg-emerald-900 text-emerald-100 sm:h-9 sm:w-9">
              <GraduationCap className="h-4 w-4 sm:h-5 sm:w-5" />
            </div>
            <div className="min-w-0">
              <span className="block truncate text-sm tracking-tight sm:text-base">
                Class Resources
              </span>
              <span className="hidden text-xs font-normal text-zinc-400 sm:block">
                Daily Course Materials
              </span>
            </div>
          </Link>

          {/* Top-right narrow day-based navigation on student view */}
          {!isAdminRoute && days.length > 0 && activeDay && (
              <nav
                aria-label="Day navigation"
                className="flex min-w-0 shrink-0 items-center gap-0.5 rounded-xl border border-zinc-800 bg-zinc-900/90 p-1 sm:gap-1"
              >
                <button
                  type="button"
                  disabled={!prevDay}
                  onClick={() =>
                    prevDay && setActiveDayNumber(prevDay.dayNumber)
                  }
                  title={prevDay ? `Day ${prevDay.dayNumber}` : "First day"}
                  className="flex h-7 w-6 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30 disabled:hover:bg-transparent sm:w-7"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>

                <div className="relative flex min-w-0 items-center">
                  <select
                    aria-label="Select class day"
                    value={activeDay.dayNumber}
                    onChange={(e) => setActiveDayNumber(Number(e.target.value))}
                    className="max-w-[7.5rem] cursor-pointer appearance-none truncate rounded-lg bg-emerald-800 px-2 py-1 text-center text-xs font-medium text-emerald-50 shadow-xs transition hover:bg-emerald-700 focus:outline-none sm:max-w-[16rem] sm:px-3 md:max-w-[20rem]"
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
                </div>

                <button
                  type="button"
                  disabled={!nextDay}
                  onClick={() =>
                    nextDay && setActiveDayNumber(nextDay.dayNumber)
                  }
                  title={nextDay ? `Day ${nextDay.dayNumber}` : "Last day"}
                  className="flex h-7 w-6 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30 disabled:hover:bg-transparent sm:w-7"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </nav>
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
    </header>
  );
}
