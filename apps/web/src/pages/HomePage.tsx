import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowUpRight,
  BookOpen,
  Calendar,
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
} from "@repo/shared";
import { useDays } from "../context/DaysContext";
import { ResourceBadge } from "../components/ResourceBadge";
import { extractExerciseHeadings } from "../lib/markdownUtils";
import {
  DIFFICULTY_STYLES,
  isMarkdownUrl,
  isRawCodeDescription,
} from "../lib/resourceUtils";
import { getCompletedCount } from "../hooks/useChecklistProgress";
import { StudentSidebar, useStudentSidebar } from "../layouts/StudentLayout";
import { api, ApiError } from "../lib/api";

const formatDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

function SidebarSection({
  title,
  href,
  items,
  onJump,
}: {
  title: string;
  href: string;
  items: Array<{ id: string; href: string; title: string; subtitle: string }>;
  onJump: () => void;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <a
        href={href}
        onClick={onJump}
        className="mb-1.5 flex items-center justify-between px-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase transition hover:text-zinc-300"
      >
        <span>{title}</span>
        <span>{items.length}</span>
      </a>
      <ul className="space-y-0.5">
        {items.map((item, idx) => (
          <li key={item.id}>
            <a
              href={item.href}
              onClick={onJump}
              className="group flex items-start gap-2.5 rounded-xl px-2 py-1.5 text-sm transition hover:bg-zinc-800/80"
            >
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-medium text-zinc-400 group-hover:bg-emerald-900/80 group-hover:text-emerald-200">
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-zinc-200 group-hover:text-emerald-300">{item.title}</p>
                <p className="truncate text-[11px] text-zinc-500">{item.subtitle}</p>
              </div>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SectionHeading({ id, icon, title, count, children }: { id: string; icon: ReactNode; title: string; count: number; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mb-2 flex items-center gap-2">
        {icon}
        <h2 className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">{title}</h2>
        <span className="text-xs text-zinc-600">{count}</span>
      </div>
      <div className="divide-y divide-zinc-800/70 border-t border-zinc-800/70">{children}</div>
    </section>
  );
}

const PROJECT_LINKS: Array<{
  key: "starterRepoUrl" | "demoUrl" | "specUrl" | "solutionUrl" | "attachmentUrl";
  label: string;
  Icon: typeof Code2;
  hoverCls: string;
}> = [
  { key: "starterRepoUrl", label: "Starter", Icon: Code2, hoverCls: "hover:text-emerald-300" },
  { key: "demoUrl", label: "Demo", Icon: Play, hoverCls: "hover:text-sky-300" },
  { key: "specUrl", label: "Spec", Icon: FileText, hoverCls: "hover:text-amber-300" },
  { key: "solutionUrl", label: "Solution", Icon: Sparkles, hoverCls: "hover:text-purple-300" },
  { key: "attachmentUrl", label: "Files", Icon: Download, hoverCls: "hover:text-zinc-200" },
];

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
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);

  useEffect(() => { setSearch(""); }, [activeDay?.id]);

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
      .then((data) => { if (!ignore) setProjects(data); })
      .catch(() => { if (!ignore) setProjects([]); })
      .finally(() => { if (!ignore) setProjectsLoading(false); });
    return () => { ignore = true; };
  }, [activeDay]);

  useEffect(() => {
    if (loading || projectsLoading || !location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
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
        setRemainingAttempts(typeof err.remainingAttempts === "number" ? err.remainingAttempts : null);
        setRetryAfterSeconds(typeof err.retryAfterSeconds === "number" ? err.retryAfterSeconds : null);
      } else {
        setUnlockError(err instanceof Error ? err.message : "Failed to unlock day");
      }
    } finally {
      setUnlocking(false);
    }
  };

  const grouped = useMemo(() => {
    const resources = activeDay?.resources ?? [];
    return {
      materials: resources.filter((r) => r.type !== "CODE" && r.type !== "ASSIGNMENT"),
      code: resources.filter((r) => r.type === "CODE"),
      challenges: resources.filter((r) => r.type === "ASSIGNMENT"),
      projects,
    };
  }, [activeDay, projects]);

  // Memoize localStorage progress lookups so typing in the search filter stays O(1)
  const challengeProgress = useMemo(() => {
    const map = new Map<string, { total: number; done: number; pct: number }>();
    for (const ex of grouped.challenges) {
      const total = ex.content ? extractExerciseHeadings(ex.content).length : 0;
      const done = Math.min(total, getCompletedCount(`exercise-progress:${ex.id}`));
      map.set(ex.id, { total, done, pct: total > 0 ? Math.round((done / total) * 100) : 0 });
    }
    return map;
  }, [grouped.challenges]);

  const projectProgress = useMemo(() => {
    const map = new Map<string, { total: number; done: number; pct: number }>();
    for (const p of grouped.projects) {
      const total = p.milestones.length;
      const done = getCompletedCount(`mini-project-progress:${p.id}`);
      map.set(p.id, { total, done, pct: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0 });
    }
    return map;
  }, [grouped.projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return grouped;
    const matchRes = (r: (typeof grouped.materials)[number]) =>
      r.title.toLowerCase().includes(q) ||
      (r.description ?? "").toLowerCase().includes(q) ||
      RESOURCE_TYPE_LABELS[r.type].toLowerCase().includes(q);
    return {
      materials: grouped.materials.filter(matchRes),
      code: grouped.code.filter((item) => {
        const lang = inferCodeLanguage(item.filename || item.url, item.language);
        return (
          matchRes(item) ||
          (item.filename ?? "").toLowerCase().includes(q) ||
          (lang ? CODE_LANGUAGE_LABELS[lang].toLowerCase().includes(q) : false)
        );
      }),
      challenges: grouped.challenges.filter(matchRes),
      projects: grouped.projects.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          (p.summary ?? "").toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q)) ||
          PROJECT_DIFFICULTY_LABELS[p.difficulty].toLowerCase().includes(q)
      ),
    };
  }, [grouped, search]);

  const totalItemsCount = grouped.materials.length + grouped.code.length + grouped.challenges.length + grouped.projects.length;
  const filteredTotalCount = filtered.materials.length + filtered.code.length + filtered.challenges.length + filtered.projects.length;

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
          <h2 className="mt-3 text-base font-semibold text-zinc-100">No class days published yet</h2>
          <p className="mt-1 text-sm text-zinc-400">Check back soon for daily lecture slides, readings, and assignments.</p>
        </div>
      </div>
    );
  }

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
            <span className="rounded-full bg-emerald-950 px-2 py-0.5 text-xs font-medium text-emerald-300">{totalItemsCount}</span>
          )
        }
      >
        {activeDay.isLocked ? (
          <p className="py-2 text-xs text-zinc-500 italic">Enter the day password to view materials.</p>
        ) : totalItemsCount === 0 && !projectsLoading ? (
          <p className="py-2 text-xs text-zinc-500 italic">No materials posted for this day yet.</p>
        ) : (
          <div className="space-y-4">
            <SidebarSection
              title="Materials"
              href="#section-materials"
              onJump={handleSidebarJump}
              items={grouped.materials.map((r) => ({ id: r.id, href: `#resource-${r.id}`, title: r.title, subtitle: RESOURCE_TYPE_LABELS[r.type] }))}
            />
            <SidebarSection
              title="Code & Workspaces"
              href="#section-code"
              onJump={handleSidebarJump}
              items={grouped.code.map((item) => {
                const lang = inferCodeLanguage(item.filename || item.url, item.language);
                const subtitle = (item.fileCount ?? 0) > 0
                  ? `${item.fileCount} ${item.fileCount === 1 ? "file" : "files"}`
                  : lang ? CODE_LANGUAGE_LABELS[lang] : "Code";
                return { id: item.id, href: `#resource-${item.id}`, title: item.title, subtitle };
              })}
            />
            <SidebarSection
              title="Coding Challenges"
              href="#section-challenges"
              onJump={handleSidebarJump}
              items={grouped.challenges.map((ex) => ({ id: ex.id, href: `#resource-${ex.id}`, title: ex.title, subtitle: "Challenge" }))}
            />
            <SidebarSection
              title="Mini Projects"
              href="#section-projects"
              onJump={handleSidebarJump}
              items={grouped.projects.map((p) => ({ id: p.id, href: `#project-${p.id}`, title: p.title, subtitle: PROJECT_DIFFICULTY_LABELS[p.difficulty] }))}
            />
          </div>
        )}
      </StudentSidebar>

      <div className="mx-auto max-w-4xl space-y-8">
        {activeDay.isLocked ? (
          <section className="mx-auto max-w-sm py-12 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-amber-950/70 text-amber-300">
              <Lock className="h-5 w-5" />
            </div>
            <div className="mt-4 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <span className="font-semibold text-emerald-400">Day {activeDay.dayNumber}</span>
              {activeDay.date && <><span>·</span><span>{formatDate(activeDay.date)}</span></>}
            </div>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-100">{activeDay.title}</h1>
            <p className="mt-2 text-sm text-zinc-400">Enter the class password to unlock today&apos;s materials.</p>

            {unlockError && (
              <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-900/70 bg-red-950/50 p-3.5 text-left text-sm text-red-300">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <div>
                  <p className="font-medium">{unlockError}</p>
                  {remainingAttempts !== null && remainingAttempts > 0 && (
                    <p className="mt-0.5 text-xs text-red-400">
                      {remainingAttempts} {remainingAttempts === 1 ? "attempt" : "attempts"} remaining before temporary lockout.
                    </p>
                  )}
                  {retryAfterSeconds !== null && (
                    <p className="mt-0.5 text-xs text-red-400">
                      Try again in {retryAfterSeconds >= 60 ? `${Math.ceil(retryAfterSeconds / 60)} minute(s)` : `${retryAfterSeconds} second(s)`}.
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
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900/70 py-2.5 pr-3.5 pl-10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <button type="submit" disabled={unlocking} className="w-full rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-600 disabled:opacity-50">
                {unlocking ? "Verifying..." : "Unlock Day"}
              </button>
            </form>
          </section>
        ) : (
          <>
            <header className="space-y-3 border-b border-zinc-800/80 pb-5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-md bg-emerald-950/90 px-2 py-0.5 font-semibold text-emerald-300">Day {activeDay.dayNumber}</span>
                {activeDay.date && (
                  <span className="inline-flex items-center gap-1 text-zinc-400">
                    <Calendar className="h-3.5 w-3.5 text-zinc-500" />
                    {formatDate(activeDay.date)}
                  </span>
                )}
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">{activeDay.title}</h1>
              {activeDay.summary && <p className="max-w-3xl text-sm leading-relaxed text-zinc-400">{activeDay.summary}</p>}
              {totalItemsCount > 0 && (
                <div className="relative max-w-sm pt-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter today's items..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900/60 py-1.5 pr-8 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none sm:text-sm"
                  />
                  {search && (
                    <button type="button" onClick={() => setSearch("")} aria-label="Clear search" className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 transition hover:text-zinc-200">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
            </header>

            {totalItemsCount === 0 && !projectsLoading ? (
              <p className="py-10 text-center text-sm text-zinc-500">No materials have been posted for Day {activeDay.dayNumber} yet.</p>
            ) : filteredTotalCount === 0 && !projectsLoading ? (
              <div className="py-10 text-center">
                <p className="text-sm text-zinc-400">No items match &ldquo;{search}&rdquo;.</p>
                <button type="button" onClick={() => setSearch("")} className="mt-3 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700">
                  Clear filter
                </button>
              </div>
            ) : (
              <div className="space-y-9">
                {filtered.materials.length > 0 && (
                  <SectionHeading id="section-materials" icon={<BookOpen className="h-4 w-4 text-emerald-400" />} title="Materials" count={filtered.materials.length}>
                    {filtered.materials.map((resource) => {
                      const isInternal = Boolean(resource.content) || isMarkdownUrl(resource.url) || isGoogleSlidesUrl(resource.url);
                      const rowBody = (
                        <>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <ResourceBadge type={resource.type} />
                              <h3 className="text-sm font-semibold text-zinc-100 transition group-hover:text-emerald-300 sm:text-base">{resource.title}</h3>
                            </div>
                            {resource.description && !isRawCodeDescription(resource.description) && (
                              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">{resource.description}</p>
                            )}
                          </div>
                          {isInternal ? (
                            <ArrowUpRight className="mt-1 h-4 w-4 shrink-0 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                          ) : (
                            <ExternalLink className="mt-1 h-4 w-4 shrink-0 text-zinc-600 transition group-hover:text-emerald-400" />
                          )}
                        </>
                      );
                      const rowCls = "group -mx-2 flex scroll-mt-20 items-start justify-between gap-4 rounded-xl px-2 py-3.5 transition hover:bg-zinc-900/60";
                      return isInternal ? (
                        <Link key={resource.id} id={`resource-${resource.id}`} to={`/resources/${resource.id}`} className={rowCls}>{rowBody}</Link>
                      ) : (
                        <a key={resource.id} id={`resource-${resource.id}`} href={resource.url ?? "#"} target="_blank" rel="noopener noreferrer" className={rowCls}>{rowBody}</a>
                      );
                    })}
                  </SectionHeading>
                )}

                {filtered.code.length > 0 && (
                  <SectionHeading id="section-code" icon={<Code2 className="h-4 w-4 text-emerald-400" />} title="Code & Workspaces" count={filtered.code.length}>
                    {filtered.code.map((item) => {
                      const isFolder = (item.fileCount ?? 0) > 0;
                      const lang = inferCodeLanguage(item.filename || item.url, item.language, item.content);
                      return (
                        <div key={item.id} id={`resource-${item.id}`} className="group relative -mx-2 flex scroll-mt-20 items-start justify-between gap-4 rounded-xl px-2 py-3.5 transition hover:bg-zinc-900/60">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              {isFolder ? (
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-950/80 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                                  <FolderCode className="h-3 w-3" />
                                  {item.fileCount} {item.fileCount === 1 ? "file" : "files"}
                                </span>
                              ) : lang && (
                                <span className="rounded-md bg-emerald-950/80 px-2 py-0.5 text-[11px] font-medium text-emerald-300">{CODE_LANGUAGE_LABELS[lang]}</span>
                              )}
                              <Link to={`/code/${item.id}`} className="text-sm font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300 sm:text-base">{item.title}</Link>
                              {item.githubRepoUrl && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
                                  <GitBranch className="h-3 w-3 text-emerald-500/80" />
                                  GitHub
                                </span>
                              )}
                            </div>
                            {!isFolder && item.filename && <p className="mt-1 font-mono text-xs text-zinc-500">{item.filename}</p>}
                            {item.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">{item.description}</p>}
                          </div>
                          <div className="mt-1 flex shrink-0 items-center gap-2">
                            {item.url && (
                              <a href={item.url} target="_blank" rel="noopener noreferrer" title="Open source" className="relative z-10 rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200">
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                            <ArrowUpRight className="h-4 w-4 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                          </div>
                        </div>
                      );
                    })}
                  </SectionHeading>
                )}

                {filtered.challenges.length > 0 && (
                  <SectionHeading id="section-challenges" icon={<ClipboardList className="h-4 w-4 text-teal-400" />} title="Coding Challenges" count={filtered.challenges.length}>
                    {filtered.challenges.map((exercise) => {
                      const prog = challengeProgress.get(exercise.id) ?? { total: 0, done: 0, pct: 0 };
                      return (
                        <div key={exercise.id} id={`resource-${exercise.id}`} className="group relative -mx-2 flex scroll-mt-20 items-start justify-between gap-4 rounded-xl px-2 py-3.5 transition hover:bg-zinc-900/60">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <ResourceBadge type={exercise.type} />
                              <Link to={`/exercises/${exercise.id}`} className="text-sm font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300 sm:text-base">{exercise.title}</Link>
                              {prog.total > 0 && <span className="text-xs text-zinc-500">{prog.done}/{prog.total} done</span>}
                            </div>
                            {exercise.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">{exercise.description}</p>}
                            {prog.total > 0 && (
                              <div className="mt-2 h-1 max-w-xs overflow-hidden rounded-full bg-zinc-800">
                                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${prog.pct}%` }} />
                              </div>
                            )}
                          </div>
                          <div className="mt-1 flex shrink-0 items-center gap-2">
                            {exercise.url && (
                              <a href={exercise.url} target="_blank" rel="noopener noreferrer" title="Open source document" className="relative z-10 rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200">
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                            <ArrowUpRight className="h-4 w-4 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                          </div>
                        </div>
                      );
                    })}
                  </SectionHeading>
                )}

                {filtered.projects.length > 0 && (
                  <SectionHeading id="section-projects" icon={<Rocket className="h-4 w-4 text-emerald-400" />} title="Mini Projects" count={filtered.projects.length}>
                    {filtered.projects.map((project) => {
                      const prog = projectProgress.get(project.id) ?? { total: 0, done: 0, pct: 0 };
                      const links = PROJECT_LINKS.filter((l) => Boolean(project[l.key]));
                      return (
                        <div key={project.id} id={`project-${project.id}`} className="group relative -mx-2 flex scroll-mt-20 items-start justify-between gap-4 rounded-xl px-2 py-4 transition hover:bg-zinc-900/60">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${DIFFICULTY_STYLES[project.difficulty]}`}>
                                {PROJECT_DIFFICULTY_LABELS[project.difficulty]}
                              </span>
                              <Link to={`/projects/${project.id}`} className="text-sm font-semibold text-zinc-100 transition after:absolute after:inset-0 group-hover:text-emerald-300 sm:text-base">{project.title}</Link>
                              {project.estimatedMinutes && (
                                <span className="inline-flex items-center gap-1 text-xs text-zinc-500"><Clock className="h-3 w-3" />~{project.estimatedMinutes}m</span>
                              )}
                              {project.dueDate && (
                                <span className="text-xs text-amber-300/90">
                                  Due {new Date(project.dueDate).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                                </span>
                              )}
                            </div>
                            {project.summary && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400 sm:text-sm">{project.summary}</p>}
                            {prog.total > 0 && (
                              <div className="mt-2 flex items-center gap-2.5">
                                <div className="h-1 w-32 overflow-hidden rounded-full bg-zinc-800">
                                  <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${prog.pct}%` }} />
                                </div>
                                <span className="text-[11px] text-zinc-500">{prog.done}/{prog.total} milestones</span>
                              </div>
                            )}
                            {links.length > 0 && (
                              <div className="relative z-10 mt-2.5 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                                {links.map(({ key, label, Icon, hoverCls }) => (
                                  <a key={key} href={project[key]!} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 transition ${hoverCls}`}>
                                    <Icon className="h-3.5 w-3.5" />
                                    {label}
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                          <ArrowUpRight className="mt-1 h-4 w-4 shrink-0 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-400" />
                        </div>
                      );
                    })}
                  </SectionHeading>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
