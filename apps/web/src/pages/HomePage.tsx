import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Clock,
  Code2,
  Download,
  ExternalLink,
  FileText,
  FolderCode,
  FolderOpen,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Play,
  Rocket,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import {
  CODE_LANGUAGE_LABELS,
  PROJECT_DIFFICULTY_LABELS,
  RESOURCE_TYPE_LABELS,
  inferCodeLanguage,
  isGoogleSlidesUrl,
  type MiniProjectDTO,
  type ProjectDifficulty,
} from "@repo/shared";
import { useDays } from "../context/DaysContext";
import { ResourceBadge } from "../components/ResourceBadge";
import { extractExerciseHeadings } from "../lib/markdownUtils";
import {
  StudentSidebar,
  useStudentSidebar,
} from "../layouts/StudentLayout";
import { api, ApiError } from "../lib/api";

const DIFFICULTY_STYLES: Record<ProjectDifficulty, string> = {
  BEGINNER: "border-emerald-700/60 bg-emerald-950/80 text-emerald-300",
  INTERMEDIATE: "border-sky-700/60 bg-sky-950/80 text-sky-300",
  ADVANCED: "border-purple-700/60 bg-purple-950/80 text-purple-300",
};

function isMarkdownUrl(url: string | null): boolean {
  if (!url) return false;
  const clean = url.split("?")[0].split("#")[0].toLowerCase();
  return clean.endsWith(".md") || clean.endsWith(".markdown");
}

function getCompletedCount(storageKey: string): number {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function HomePage() {
  const { days, activeDay, refreshDays, loading, error } = useDays();
  const { closeSidebar } = useStudentSidebar();
  const location = useLocation();

  const [search, setSearch] = useState("");
  const [projects, setProjects] = useState<MiniProjectDTO[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(
    null
  );
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(
    null
  );

  // Reset search when switching days
  useEffect(() => {
    setSearch("");
  }, [activeDay?.id]);

  // Fetch day-scoped mini projects (unassigned projects are intentionally excluded)
  useEffect(() => {
    if (!activeDay || activeDay.isLocked) {
      setProjects([]);
      setProjectsLoading(false);
      return;
    }

    let ignore = false;
    setProjectsLoading(true);
    api
      .getPublicMiniProjects({ dayId: activeDay.id })
      .then((data) => {
        if (!ignore) setProjects(data);
      })
      .catch(() => {
        if (!ignore) setProjects([]);
      })
      .finally(() => {
        if (!ignore) setProjectsLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [activeDay]);

  // Support scrolling to section hash (e.g., from legacy /code, /exercises, /projects redirects)
  useEffect(() => {
    if (loading || projectsLoading || !location.hash) return;
    const id = location.hash.slice(1);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [loading, projectsLoading, location.hash, activeDay?.id]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeDay) return;
    setUnlockError(null);
    setUnlocking(true);
    try {
      await api.unlockDay(activeDay.id, password);
      setPassword("");
      setRemainingAttempts(null);
      setRetryAfterSeconds(null);
      await refreshDays();
    } catch (err) {
      if (err instanceof ApiError) {
        setUnlockError(err.message);
        setRemainingAttempts(
          typeof err.remainingAttempts === "number"
            ? err.remainingAttempts
            : null
        );
        setRetryAfterSeconds(
          typeof err.retryAfterSeconds === "number"
            ? err.retryAfterSeconds
            : null
        );
      } else {
        setUnlockError(
          err instanceof Error ? err.message : "Failed to unlock day"
        );
      }
    } finally {
      setUnlocking(false);
    }
  };

  // Unfiltered grouped collections for the active day (for sidebar & section counts)
  const grouped = useMemo(() => {
    const resources = activeDay?.resources ?? [];
    const materials = resources.filter(
      (r) => r.type !== "CODE" && r.type !== "ASSIGNMENT"
    );
    const code = resources.filter((r) => r.type === "CODE");
    const challenges = resources.filter((r) => r.type === "ASSIGNMENT");
    return { materials, code, challenges, projects };
  }, [activeDay, projects]);

  // Search-filtered grouped collections
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return grouped;

    const matchResource = (res: (typeof grouped.materials)[number]) =>
      res.title.toLowerCase().includes(q) ||
      (res.description ?? "").toLowerCase().includes(q) ||
      RESOURCE_TYPE_LABELS[res.type].toLowerCase().includes(q);

    return {
      materials: grouped.materials.filter(matchResource),
      code: grouped.code.filter((item) => {
        const resolvedLang = inferCodeLanguage(
          item.filename || item.url,
          item.language
        );
        return (
          matchResource(item) ||
          (item.filename ?? "").toLowerCase().includes(q) ||
          (resolvedLang
            ? CODE_LANGUAGE_LABELS[resolvedLang].toLowerCase().includes(q)
            : false)
        );
      }),
      challenges: grouped.challenges.filter(matchResource),
      projects: grouped.projects.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          (p.summary ?? "").toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q)) ||
          PROJECT_DIFFICULTY_LABELS[p.difficulty].toLowerCase().includes(q)
      ),
    };
  }, [grouped, search]);

  const totalItemsCount =
    grouped.materials.length +
    grouped.code.length +
    grouped.challenges.length +
    grouped.projects.length;

  const filteredTotalCount =
    filtered.materials.length +
    filtered.code.length +
    filtered.challenges.length +
    filtered.projects.length;

  const formatDate = (iso: string | null) => {
    if (!iso) return null;
    return new Date(iso).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="rounded-xl border border-red-900/60 bg-red-950/40 p-6 text-red-300">
          <p className="font-medium">Unable to load class materials</p>
          <p className="mt-1 text-sm text-red-400">{error}</p>
        </div>
      </div>
    );
  }

  if (days.length === 0 || !activeDay) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-12 text-center">
          <FolderOpen className="mx-auto h-10 w-10 text-zinc-500" />
          <h2 className="mt-3 text-base font-semibold text-zinc-100">
            No class days published yet
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            Check back soon for daily lecture slides, readings, and assignments.
          </p>
        </div>
      </div>
    );
  }

  const sectionJumpLinks = [
    grouped.materials.length > 0 && {
      id: "section-materials",
      label: "Materials",
      count: grouped.materials.length,
      icon: BookOpen,
    },
    grouped.code.length > 0 && {
      id: "section-code",
      label: "Code",
      count: grouped.code.length,
      icon: Code2,
    },
    grouped.challenges.length > 0 && {
      id: "section-challenges",
      label: "Challenges",
      count: grouped.challenges.length,
      icon: ClipboardList,
    },
    grouped.projects.length > 0 && {
      id: "section-projects",
      label: "Mini Projects",
      count: grouped.projects.length,
      icon: Rocket,
    },
  ].filter(Boolean) as {
    id: string;
    label: string;
    count: number;
    icon: typeof BookOpen;
  }[];

  const handleSidebarJump = () => {
    if (search) setSearch("");
    closeSidebar();
  };

  return (
    <>
      <StudentSidebar
        icon={<Layers className="h-4 w-4 text-emerald-400" />}
        title={`Day ${activeDay.dayNumber} Contents`}
        badge={
          activeDay.isLocked ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-950/80 px-2 py-0.5 text-xs font-medium text-amber-300">
              <Lock className="h-3 w-3" />
              Locked
            </span>
          ) : (
            <span className="rounded-full bg-emerald-950 px-2 py-0.5 text-xs font-medium text-emerald-300">
              {totalItemsCount}
            </span>
          )
        }
      >
        {activeDay.isLocked ? (
          <p className="py-2 text-xs text-zinc-500 italic">
            Enter the day password to view materials.
          </p>
        ) : totalItemsCount === 0 && !projectsLoading ? (
          <p className="py-2 text-xs text-zinc-500 italic">
            No materials posted for this day yet.
          </p>
        ) : (
          <div className="space-y-4">
            {grouped.materials.length > 0 && (
              <div>
                <a
                  href="#section-materials"
                  onClick={handleSidebarJump}
                  className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase transition hover:text-zinc-300"
                >
                  <span>Materials</span>
                  <span>{grouped.materials.length}</span>
                </a>
                <ul className="space-y-0.5">
                  {grouped.materials.map((res, idx) => (
                    <li key={res.id}>
                      <a
                        href={`#resource-${res.id}`}
                        onClick={handleSidebarJump}
                        className="group flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm transition hover:bg-zinc-800/80"
                      >
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-medium text-zinc-400 group-hover:bg-emerald-900/80 group-hover:text-emerald-200">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-zinc-200 group-hover:text-emerald-300">
                            {res.title}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {RESOURCE_TYPE_LABELS[res.type]}
                          </p>
                        </div>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {grouped.code.length > 0 && (
              <div>
                <a
                  href="#section-code"
                  onClick={handleSidebarJump}
                  className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase transition hover:text-zinc-300"
                >
                  <span>Code &amp; Workspaces</span>
                  <span>{grouped.code.length}</span>
                </a>
                <ul className="space-y-0.5">
                  {grouped.code.map((item, idx) => {
                    const resolvedLang = inferCodeLanguage(
                      item.filename || item.url,
                      item.language
                    );
                    return (
                      <li key={item.id}>
                        <a
                          href={`#resource-${item.id}`}
                          onClick={handleSidebarJump}
                          className="group flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm transition hover:bg-zinc-800/80"
                        >
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-medium text-zinc-400 group-hover:bg-emerald-900/80 group-hover:text-emerald-200">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-zinc-200 group-hover:text-emerald-300">
                              {item.title}
                            </p>
                            <p className="truncate text-[11px] text-zinc-500">
                              {(item.fileCount ?? 0) > 0
                                ? `${item.fileCount} ${item.fileCount === 1 ? "file" : "files"}`
                                : resolvedLang
                                  ? CODE_LANGUAGE_LABELS[resolvedLang]
                                  : "Code"}
                            </p>
                          </div>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {grouped.challenges.length > 0 && (
              <div>
                <a
                  href="#section-challenges"
                  onClick={handleSidebarJump}
                  className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase transition hover:text-zinc-300"
                >
                  <span>Coding Challenges</span>
                  <span>{grouped.challenges.length}</span>
                </a>
                <ul className="space-y-0.5">
                  {grouped.challenges.map((ex, idx) => (
                    <li key={ex.id}>
                      <a
                        href={`#resource-${ex.id}`}
                        onClick={handleSidebarJump}
                        className="group flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm transition hover:bg-zinc-800/80"
                      >
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-medium text-zinc-400 group-hover:bg-emerald-900/80 group-hover:text-emerald-200">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-zinc-200 group-hover:text-emerald-300">
                            {ex.title}
                          </p>
                          <p className="text-[11px] text-zinc-500">Challenge</p>
                        </div>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {grouped.projects.length > 0 && (
              <div>
                <a
                  href="#section-projects"
                  onClick={handleSidebarJump}
                  className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase transition hover:text-zinc-300"
                >
                  <span>Mini Projects</span>
                  <span>{grouped.projects.length}</span>
                </a>
                <ul className="space-y-0.5">
                  {grouped.projects.map((p, idx) => (
                    <li key={p.id}>
                      <a
                        href={`#project-${p.id}`}
                        onClick={handleSidebarJump}
                        className="group flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm transition hover:bg-zinc-800/80"
                      >
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-medium text-zinc-400 group-hover:bg-emerald-900/80 group-hover:text-emerald-200">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-zinc-200 group-hover:text-emerald-300">
                            {p.title}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {PROJECT_DIFFICULTY_LABELS[p.difficulty]}
                          </p>
                        </div>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </StudentSidebar>

      <div className="space-y-8">
        {activeDay.isLocked ? (
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-8 sm:p-10">
            <div className="mx-auto max-w-md text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-700/60 bg-amber-950/70 text-amber-300">
                <Lock className="h-6 w-6" />
              </div>
              <div className="mt-4 flex items-center justify-center gap-2">
                <span className="inline-flex items-center rounded-md border border-emerald-700/60 bg-emerald-900 px-2.5 py-0.5 text-xs font-semibold text-emerald-100">
                  Day {activeDay.dayNumber}
                </span>
                {activeDay.date && (
                  <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                    <Calendar className="h-3.5 w-3.5 text-emerald-400" />
                    {formatDate(activeDay.date)}
                  </span>
                )}
              </div>
              <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-100">
                {activeDay.title}
              </h1>
              <p className="mt-2 text-sm text-zinc-400">
                This day&apos;s materials are password-protected. Enter the
                class password to unlock them on this device.
              </p>

              {unlockError && (
                <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-900/70 bg-red-950/50 p-3.5 text-left text-sm text-red-300">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <div>
                    <p className="font-medium">{unlockError}</p>
                    {remainingAttempts !== null && remainingAttempts > 0 && (
                      <p className="mt-0.5 text-xs text-red-400">
                        {remainingAttempts}{" "}
                        {remainingAttempts === 1 ? "attempt" : "attempts"}{" "}
                        remaining before temporary lockout.
                      </p>
                    )}
                    {retryAfterSeconds !== null && (
                      <p className="mt-0.5 text-xs text-red-400">
                        Try again in{" "}
                        {retryAfterSeconds >= 60
                          ? `${Math.ceil(retryAfterSeconds / 60)} minute(s)`
                          : `${retryAfterSeconds} second(s)`}
                        .
                      </p>
                    )}
                  </div>
                </div>
              )}

              <form onSubmit={handleUnlock} className="mt-6 space-y-3">
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter day password..."
                    className="w-full rounded-xl border border-zinc-700 bg-zinc-950 py-2.5 pr-3.5 pl-10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={unlocking}
                  className="w-full rounded-xl bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-emerald-50 transition hover:bg-emerald-700 disabled:opacity-50"
                >
                  {unlocking ? "Verifying..." : "Unlock Day"}
                </button>
              </form>
            </div>
          </section>
        ) : (
          <>
            {/* Active Day Header */}
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex items-center rounded-md border border-emerald-700/60 bg-emerald-900 px-2.5 py-0.5 text-xs font-semibold text-emerald-100">
                    Day {activeDay.dayNumber}
                  </span>
                  {activeDay.date && (
                    <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                      <Calendar className="h-3.5 w-3.5 text-emerald-400" />
                      {formatDate(activeDay.date)}
                    </span>
                  )}
                </div>
                <span className="text-xs font-medium text-zinc-500">
                  {totalItemsCount}{" "}
                  {totalItemsCount === 1 ? "item" : "items"}
                </span>
              </div>

              <h1 className="mt-3 text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
                {activeDay.title}
              </h1>

              {activeDay.summary && (
                <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-400">
                  {activeDay.summary}
                </p>
              )}

              {totalItemsCount > 0 && (
                <div className="mt-5 flex flex-col gap-3 border-t border-zinc-800 pt-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="relative max-w-sm flex-1">
                    <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter today's materials, code, challenges..."
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-2 pr-8 pl-9 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/25 focus:outline-none"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        aria-label="Clear search"
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 transition hover:text-zinc-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {sectionJumpLinks.length > 1 && (
                    <nav
                      aria-label="Jump to section"
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {sectionJumpLinks.map((sec) => {
                        const Icon = sec.icon;
                        return (
                          <a
                            key={sec.id}
                            href={`#${sec.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-emerald-700/60 hover:bg-zinc-800 hover:text-emerald-200"
                          >
                            <Icon className="h-3.5 w-3.5 text-emerald-400" />
                            <span>{sec.label}</span>
                            <span className="text-zinc-500">{sec.count}</span>
                          </a>
                        );
                      })}
                    </nav>
                  )}
                </div>
              )}
            </section>

            {/* Empty / No Search Matches States */}
            {totalItemsCount === 0 && !projectsLoading ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-10 text-center text-sm text-zinc-500">
                No materials have been posted for Day {activeDay.dayNumber} yet.
              </div>
            ) : filteredTotalCount === 0 && !projectsLoading ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-10 text-center">
                <p className="text-sm text-zinc-400">
                  No items match &ldquo;{search}&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="mt-3 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
                >
                  Clear filter
                </button>
              </div>
            ) : (
              <div className="space-y-10">
                {/* Section 1: Materials (Slides, Video, Reading, Other) */}
                {filtered.materials.length > 0 && (
                  <section id="section-materials" className="scroll-mt-24 space-y-4">
                    <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2.5">
                      <div className="flex items-center gap-2">
                        <BookOpen className="h-4 w-4 text-emerald-400" />
                        <h2 className="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
                          Materials
                        </h2>
                        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">
                          {filtered.materials.length}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                      {filtered.materials.map((resource) => {
                        const hasMarkdown =
                          Boolean(resource.content) ||
                          isMarkdownUrl(resource.url);
                        const isSlidesDeck = isGoogleSlidesUrl(resource.url);

                        if (!hasMarkdown && !isSlidesDeck) {
                          return (
                            <a
                              key={resource.id}
                              id={`resource-${resource.id}`}
                              href={resource.url ?? "#"}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group flex scroll-mt-24 items-start justify-between gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 transition hover:border-emerald-700/70 hover:bg-zinc-900"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2.5">
                                  <ResourceBadge type={resource.type} />
                                  <h3 className="text-base font-semibold text-zinc-100 group-hover:text-emerald-300">
                                    {resource.title}
                                  </h3>
                                </div>
                                {resource.description && (
                                  <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                                    {resource.description}
                                  </p>
                                )}
                              </div>
                              <ExternalLink className="mt-1 h-4 w-4 shrink-0 text-zinc-500 transition group-hover:text-emerald-400" />
                            </a>
                          );
                        }

                        return (
                          <Link
                            key={resource.id}
                            id={`resource-${resource.id}`}
                            to={`/resources/${resource.id}`}
                            className="group flex scroll-mt-24 items-start justify-between gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 transition hover:border-emerald-700/70 hover:bg-zinc-900"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2.5">
                                <ResourceBadge type={resource.type} />
                                {!isSlidesDeck && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                                    <FileText className="h-3 w-3 text-emerald-400" />
                                    Markdown
                                  </span>
                                )}
                                <h3 className="text-base font-semibold text-zinc-100 group-hover:text-emerald-300">
                                  {resource.title}
                                </h3>
                              </div>
                              {resource.description && (
                                <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                                  {resource.description}
                                </p>
                              )}
                            </div>
                            <ArrowUpRight className="mt-1 h-4 w-4 shrink-0 text-zinc-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                          </Link>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Section 2: Code & Workspaces */}
                {filtered.code.length > 0 && (
                  <section id="section-code" className="scroll-mt-24 space-y-4">
                    <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2.5">
                      <div className="flex items-center gap-2">
                        <Code2 className="h-4 w-4 text-emerald-400" />
                        <h2 className="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
                          Code &amp; Workspaces
                        </h2>
                        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">
                          {filtered.code.length}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                      {filtered.code.map((item) => {
                        const isFolder = (item.fileCount ?? 0) > 0;
                        const resolvedLang = inferCodeLanguage(
                          item.filename || item.url,
                          item.language,
                          item.content
                        );
                        const lineCount = item.content
                          ? item.content.replace(/\r\n/g, "\n").split("\n")
                              .length
                          : null;

                        return (
                          <div
                            key={item.id}
                            id={`resource-${item.id}`}
                            className="group relative flex scroll-mt-24 flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 transition hover:border-emerald-700/70 hover:bg-zinc-900"
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                {isFolder ? (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800/60 bg-emerald-950/70 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                                    <FolderCode className="h-3 w-3" />
                                    {item.fileCount}{" "}
                                    {item.fileCount === 1 ? "file" : "files"}
                                  </span>
                                ) : (
                                  resolvedLang && (
                                    <span className="rounded-full border border-emerald-800/60 bg-emerald-950/70 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
                                      {CODE_LANGUAGE_LABELS[resolvedLang]}
                                    </span>
                                  )
                                )}
                                {item.githubRepoUrl && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                                    <GitBranch className="h-3 w-3 text-emerald-400" />
                                    GitHub
                                  </span>
                                )}
                                {lineCount !== null && !isFolder && (
                                  <span className="text-xs text-zinc-500">
                                    {lineCount}{" "}
                                    {lineCount === 1 ? "line" : "lines"}
                                  </span>
                                )}
                              </div>

                              <Link
                                to={`/code/${item.id}`}
                                className="mt-2.5 block text-base font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300"
                              >
                                {item.title}
                              </Link>

                              {!isFolder && item.filename && (
                                <p className="mt-1 font-mono text-xs text-zinc-400">
                                  {item.filename}
                                </p>
                              )}

                              {item.description && (
                                <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-zinc-400">
                                  {item.description}
                                </p>
                              )}
                            </div>

                            <div className="mt-4 flex items-center justify-between gap-2 border-t border-zinc-800/80 pt-3.5">
                              <div>
                                {item.url && (
                                  <a
                                    href={item.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="relative z-10 inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    Source
                                  </a>
                                )}
                              </div>
                              <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800/90 px-3 py-1.5 text-xs font-semibold text-emerald-50 transition group-hover:bg-emerald-700">
                                {isFolder ? "Open Workspace" : "View Code"}
                                <ArrowRight className="h-3.5 w-3.5" />
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Section 3: Coding Challenges */}
                {filtered.challenges.length > 0 && (
                  <section
                    id="section-challenges"
                    className="scroll-mt-24 space-y-4"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2.5">
                      <div className="flex items-center gap-2">
                        <ClipboardList className="h-4 w-4 text-teal-400" />
                        <h2 className="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
                          Coding Challenges
                        </h2>
                        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">
                          {filtered.challenges.length}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                      {filtered.challenges.map((exercise) => {
                        const items = exercise.content
                          ? extractExerciseHeadings(exercise.content)
                          : [];
                        const totalExercises = items.length;
                        const doneExercises = Math.min(
                          totalExercises,
                          getCompletedCount(`exercise-progress:${exercise.id}`)
                        );
                        const pct =
                          totalExercises > 0
                            ? Math.round(
                                (doneExercises / totalExercises) * 100
                              )
                            : 0;

                        return (
                          <div
                            key={exercise.id}
                            id={`resource-${exercise.id}`}
                            className="group relative flex scroll-mt-24 flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 transition hover:border-emerald-700/70 hover:bg-zinc-900"
                          >
                            <div>
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex flex-wrap items-center gap-2">
                                  <ResourceBadge type={exercise.type} />
                                  {totalExercises > 0 && (
                                    <span className="rounded-full border border-teal-800/60 bg-teal-950/70 px-2.5 py-0.5 text-xs font-medium text-teal-300">
                                      {totalExercises}{" "}
                                      {totalExercises === 1
                                        ? "Exercise"
                                        : "Exercises"}
                                    </span>
                                  )}
                                </div>
                                <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                              </div>

                              <Link
                                to={`/exercises/${exercise.id}`}
                                className="mt-2.5 block text-base font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300"
                              >
                                {exercise.title}
                              </Link>

                              {exercise.description && (
                                <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-zinc-400">
                                  {exercise.description}
                                </p>
                              )}
                            </div>

                            {(totalExercises > 0 || exercise.url) && (
                              <div className="mt-4 space-y-3 border-t border-zinc-800/80 pt-3.5">
                                {totalExercises > 0 && (
                                  <div>
                                    <div className="mb-1 flex items-center justify-between text-xs">
                                      <span className="inline-flex items-center gap-1 text-zinc-400">
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                        Progress
                                      </span>
                                      <span className="font-medium text-zinc-300">
                                        {doneExercises} / {totalExercises}
                                      </span>
                                    </div>
                                    <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                                      <div
                                        className="h-full rounded-full bg-emerald-500 transition-all"
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                  </div>
                                )}

                                {exercise.url && (
                                  <div className="flex justify-end">
                                    <a
                                      href={exercise.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title="Open source document"
                                      className="relative z-10 inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                      Source
                                    </a>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Section 4: Mini Projects (Day-scoped only) */}
                {filtered.projects.length > 0 && (
                  <section
                    id="section-projects"
                    className="scroll-mt-24 space-y-4"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2.5">
                      <div className="flex items-center gap-2">
                        <Rocket className="h-4 w-4 text-emerald-400" />
                        <h2 className="text-sm font-semibold tracking-wide text-zinc-200 uppercase">
                          Mini Projects
                        </h2>
                        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-400">
                          {filtered.projects.length}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                      {filtered.projects.map((project) => {
                        const totalMilestones = project.milestones.length;
                        const doneMilestones = getCompletedCount(
                          `mini-project-progress:${project.id}`
                        );
                        const pct =
                          totalMilestones > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  (doneMilestones / totalMilestones) * 100
                                )
                              )
                            : 0;

                        return (
                          <div
                            key={project.id}
                            id={`project-${project.id}`}
                            className="group relative flex scroll-mt-24 flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/80 p-5 transition hover:border-emerald-700/70 hover:bg-zinc-900"
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${DIFFICULTY_STYLES[project.difficulty]}`}
                                >
                                  {PROJECT_DIFFICULTY_LABELS[project.difficulty]}
                                </span>
                                {project.estimatedMinutes && (
                                  <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                                    <Clock className="h-3.5 w-3.5" />~
                                    {project.estimatedMinutes} min
                                  </span>
                                )}
                                {project.dueDate && (
                                  <span className="inline-flex items-center gap-1 text-xs text-amber-300/90">
                                    <Calendar className="h-3.5 w-3.5" />
                                    Due{" "}
                                    {new Date(
                                      project.dueDate
                                    ).toLocaleDateString(undefined, {
                                      month: "short",
                                      day: "numeric",
                                    })}
                                  </span>
                                )}
                              </div>

                              <Link
                                to={`/projects/${project.id}`}
                                className="mt-2.5 block text-base font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300"
                              >
                                {project.title}
                              </Link>

                              {project.summary && (
                                <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-zinc-400">
                                  {project.summary}
                                </p>
                              )}

                              {project.tags.length > 0 && (
                                <div className="mt-3 flex flex-wrap gap-1.5">
                                  {project.tags.map((tag) => (
                                    <span
                                      key={tag}
                                      className="rounded-md bg-zinc-800/80 px-2 py-0.5 text-[11px] font-medium text-zinc-300"
                                    >
                                      {tag}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="mt-4 space-y-3.5 border-t border-zinc-800/80 pt-3.5">
                              {totalMilestones > 0 && (
                                <div>
                                  <div className="mb-1 flex items-center justify-between text-xs">
                                    <span className="inline-flex items-center gap-1 text-zinc-400">
                                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                      Milestones
                                    </span>
                                    <span className="font-medium text-zinc-300">
                                      {doneMilestones} / {totalMilestones}
                                    </span>
                                  </div>
                                  <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                                    <div
                                      className="h-full rounded-full bg-emerald-500 transition-all"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="relative z-10 flex flex-wrap items-center gap-1.5">
                                  {project.starterRepoUrl && (
                                    <a
                                      href={project.starterRepoUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                                    >
                                      <Code2 className="h-3.5 w-3.5 text-emerald-400" />
                                      Starter
                                    </a>
                                  )}
                                  {project.demoUrl && (
                                    <a
                                      href={project.demoUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                                    >
                                      <Play className="h-3.5 w-3.5 text-sky-400" />
                                      Demo
                                    </a>
                                  )}
                                  {project.specUrl && (
                                    <a
                                      href={project.specUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                                    >
                                      <FileText className="h-3.5 w-3.5 text-amber-400" />
                                      Spec
                                    </a>
                                  )}
                                  {project.solutionUrl && (
                                    <a
                                      href={project.solutionUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                                    >
                                      <Sparkles className="h-3.5 w-3.5 text-purple-400" />
                                      Solution
                                    </a>
                                  )}
                                  {project.attachmentUrl && (
                                    <a
                                      href={project.attachmentUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:border-zinc-600 hover:text-zinc-100"
                                    >
                                      <Download className="h-3.5 w-3.5 text-zinc-400" />
                                      Files
                                    </a>
                                  )}
                                </div>

                                <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800/90 px-3 py-1.5 text-xs font-semibold text-emerald-50 transition group-hover:bg-emerald-700">
                                  Open Workspace
                                  <ArrowRight className="h-3.5 w-3.5" />
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
