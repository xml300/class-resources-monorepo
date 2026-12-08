import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Code2,
  DownloadCloud,
  ExternalLink,
  FileCode2,
  FolderCode,
  RefreshCw,
} from "lucide-react";
import {
  CODE_LANGUAGE_LABELS,
  inferCodeLanguage,
  type ResourceWithDayDTO,
} from "@repo/shared";
import { api } from "../lib/api";
import { isGithubRepoUrl } from "../lib/resourceUtils";
import { buildSingleFileWorkspace } from "../lib/singleFileWorkspace";
import { useDays } from "../context/DaysContext";
import { CodeFolderWorkspace } from "../components/CodeFolderWorkspace";
import { StudentSidebar, useStudentSidebar } from "../layouts/StudentLayout";
import { PageState } from "../components/PageState";

function isFetchableCodeUrl(url: string | null): boolean {
  if (!url) return false;
  const clean = url.split(/[?#]/)[0];
  const inferred = inferCodeLanguage(clean, null);
  return clean.startsWith("/uploads/") || (inferred !== null && inferred !== "markdown");
}

export function CodeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { closeSidebar } = useStudentSidebar();
  const { syncActiveDayNumber } = useDays();
  const [resource, setResource] = useState<ResourceWithDayDTO | null>(null);
  const [allCode, setAllCode] = useState<ResourceWithDayDTO[]>([]);
  const [fetchedCode, setFetchedCode] = useState<string | null>(null);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [pullingGithub, setPullingGithub] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        setFetchedCode(null);
        setPullError(null);
        const detail = await api.getPublicCodeResource(id);
        if (!active) return;
        setResource(detail);
        syncActiveDayNumber(detail.day.dayNumber);
        const list = await api
          .getPublicCodeResources({ dayId: detail.dayId })
          .catch(() => [] as ResourceWithDayDTO[]);
        if (!active) return;
        setAllCode(list);

        if (!detail.content && detail.url && isFetchableCodeUrl(detail.url)) {
          setFetchingRemote(true);
          try {
            const res = await fetch(detail.url, { cache: "no-store" });
            if (res.ok && active && !(res.headers.get("content-type") ?? "").includes("text/html")) {
              setFetchedCode(await res.text());
            }
          } catch {
            // Fall back to external source card
          } finally {
            if (active) setFetchingRemote(false);
          }
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load code resource");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [id, syncActiveDayNumber]);

  const availableCodeWorkspaces = useMemo(() => {
    const items = allCode.map((item) => ({ id: item.id, title: item.title }));
    return items.length > 0 ? items : resource ? [{ id: resource.id, title: resource.title }] : [];
  }, [allCode, resource]);

  const codeBody = resource ? (resource.content ?? fetchedCode) : null;
  const resolvedLanguage = useMemo(
    () =>
      resource
        ? inferCodeLanguage(resource.filename || resource.url, resource.language, codeBody)
        : null,
    [resource, codeBody]
  );
  const inferredFilename = useMemo(
    () =>
      resource
        ? resource.filename ||
          (resource.url?.startsWith("/uploads/")
            ? resource.url.split("/").pop()?.replace(/^\d+-/, "") ?? null
            : null)
        : null,
    [resource]
  );

  const folderFiles = resource?.files ?? [];
  const isCodeFolder = folderFiles.length > 0;
  const workspaceFiles = useMemo(() => {
    if (!resource) return [];
    if (resource.files && resource.files.length > 0) return resource.files;
    if (codeBody) {
      return buildSingleFileWorkspace(resource, codeBody, inferredFilename, resolvedLanguage);
    }
    return [];
  }, [resource, codeBody, inferredFilename, resolvedLanguage]);

  const handleSelectResource = useCallback(
    (targetId: string) => {
      if (targetId && targetId !== id) navigate(`/code/${targetId}`);
    },
    [id, navigate]
  );

  const handlePullExternalGithub = useCallback(async () => {
    if (!resource || pullingGithub) return;
    setPullingGithub(true);
    setPullError(null);
    try {
      const res = await api.pullPublicCodeFromGithub(resource.id);
      setResource(res.resource);
    } catch (err) {
      setPullError(err instanceof Error ? err.message : "Failed to pull repository from GitHub");
    } finally {
      setPullingGithub(false);
    }
  }, [resource, pullingGithub]);

  if (loading || error || !resource) {
    return (
      <PageState
        loading={loading}
        error={error || "Code resource not found"}
        backLabel="Back to Class Resources"
      />
    );
  }

  const canPullGithubLink = Boolean(resource.githubRepoUrl || isGithubRepoUrl(resource.url));

  return (
    <div className="space-y-6">
      <StudentSidebar
        icon={<Code2 className="h-4 w-4 text-emerald-400" />}
        title="Code Library"
        badge={
          allCode.length > 0 ? (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {allCode.length}
            </span>
          ) : undefined
        }
      >
        {allCode.length === 0 ? (
          <p className="text-xs text-zinc-500 italic">No other snippets.</p>
        ) : (
          <ul className="space-y-1">
            {allCode.map((item) => {
              const isCurrent = item.id === resource.id;
              const lang = inferCodeLanguage(
                item.filename || item.url,
                item.language,
                item.content
              );
              const itemIsFolder = (item.fileCount ?? 0) > 0;
              return (
                <li key={item.id}>
                  <Link
                    to={`/code/${item.id}`}
                    onClick={closeSidebar}
                    className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm transition ${
                      isCurrent
                        ? "bg-emerald-950/60 text-emerald-200"
                        : "text-zinc-300 hover:bg-zinc-800/70 hover:text-emerald-300"
                    }`}
                  >
                    {itemIsFolder ? (
                      <FolderCode
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          isCurrent ? "text-emerald-400" : "text-zinc-500"
                        }`}
                      />
                    ) : (
                      <FileCode2
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          isCurrent ? "text-emerald-400" : "text-zinc-500"
                        }`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Day {item.day.dayNumber}
                        {itemIsFolder
                          ? ` • ${item.fileCount} files`
                          : lang
                            ? ` • ${CODE_LANGUAGE_LABELS[lang]}`
                            : ""}
                      </p>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </StudentSidebar>

      {/* Top Back Link */}
      <div>
        <Link
          to={`/?day=${resource.day.dayNumber}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-emerald-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Day {resource.day.dayNumber} Materials
        </Link>
      </div>

      {/* Compact Borderless Header Bar */}
      <div className="space-y-2 border-b border-zinc-800/80 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="break-words text-lg font-bold tracking-tight text-zinc-100 sm:text-xl">
              {resource.title}
            </h1>

            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-800/60 bg-emerald-950/70 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              {isCodeFolder ? (
                <>
                  <FolderCode className="h-3 w-3" />
                  {folderFiles.length}{" "}
                  {folderFiles.length === 1 ? "file" : "files"}
                </>
              ) : (
                <>
                  <Code2 className="h-3 w-3" />
                  {resolvedLanguage
                    ? CODE_LANGUAGE_LABELS[resolvedLanguage]
                    : "Code"}
                </>
              )}
            </span>
          </div>

          {resource.url && !isCodeFolder && (
            <a
              href={resource.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-emerald-700 hover:text-emerald-300"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Source
            </a>
          )}
        </div>

        {resource.description && (
          <p className="max-w-3xl text-xs leading-relaxed text-zinc-400 sm:text-sm">
            {resource.description}
          </p>
        )}
      </div>

      {/* Code Workspace */}
      {fetchingRemote ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-12 text-sm text-zinc-400">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          Loading code file...
        </div>
      ) : workspaceFiles.length > 0 ? (
        <CodeFolderWorkspace
          resource={resource}
          files={workspaceFiles}
          availableResources={availableCodeWorkspaces}
          onSelectResource={handleSelectResource}
          onResourceUpdated={setResource}
        />
      ) : (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-8 text-center">
          <FileCode2 className="mx-auto h-9 w-9 text-emerald-400" />
          <h2 className="mt-3 text-base font-semibold text-zinc-100">
            Hosted Externally
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            This code resource links to an external repository or file.
          </p>
          {pullError && (
            <p className="mx-auto mt-3 max-w-md rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-200">
              {pullError}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            {canPullGithubLink && (
              <button
                type="button"
                disabled={pullingGithub}
                onClick={() => void handlePullExternalGithub()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-emerald-50 transition hover:bg-emerald-600 disabled:opacity-50"
              >
                {pullingGithub ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <DownloadCloud className="h-4 w-4" />
                )}
                {pullingGithub ? "Pulling from GitHub..." : "Pull into Workspace"}
              </button>
            )}
            {resource.url && (
              <a
                href={resource.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold transition ${
                  canPullGithubLink
                    ? "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-700 hover:text-emerald-300"
                    : "bg-emerald-800 text-emerald-50 hover:bg-emerald-700"
                }`}
              >
                <ExternalLink className="h-4 w-4" />
                Open Code Link
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
