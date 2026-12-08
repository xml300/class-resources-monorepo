import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  Code2,
  DownloadCloud,
  ExternalLink,
  FolderCode,
  GitBranch,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import {
  PUBLISH_NOW,
  getPublishStatus,
  type DayWithResourcesDTO,
  type GithubStatusDTO,
  type ResourceDTO,
} from "@repo/shared";
import { api } from "../lib/api";
import { useDeleteConfirm, usePublishToggle } from "../hooks/useAdminCrud";
import { ResourceBadge } from "../components/ResourceBadge";
import { PublishStatusBadge } from "../components/PublishControl";
import { PullFromGithubModal, PushToGithubModal } from "../components/GithubSyncModal";
import { AdminAlert, AdminButton, ConfirmDialog } from "../components/admin/AdminUI";
import { ResourceFormModal } from "../components/admin/ResourceFormModal";

export function AdminDayResourcesPage() {
  const { id } = useParams<{ id: string }>();
  const [day, setDay] = useState<DayWithResourcesDTO | null>(null);
  const [githubStatus, setGithubStatus] = useState<GithubStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<ResourceDTO | null>(null);
  const [pushModalResource, setPushModalResource] = useState<ResourceDTO | null>(null);
  const [pullModalState, setPullModalState] = useState<{ open: boolean; resource: ResourceDTO | null }>({ open: false, resource: null });
  const [togglingDay, setTogglingDay] = useState(false);
  const [openGithubMenuId, setOpenGithubMenuId] = useState<string | null>(null);

  const loadDay = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      setDay(await api.getAdminDay(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load day");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadDay();
    api.getGithubStatus().then(setGithubStatus).catch(() => setGithubStatus(null));
  }, [loadDay]);

  useEffect(() => {
    if (!openGithubMenuId) return;
    const onClick = () => setOpenGithubMenuId(null);
    window.addEventListener("click", onClick);
    return () => window.removeEventListener("click", onClick);
  }, [openGithubMenuId]);

  const { togglingId, togglePublish } = usePublishToggle<ResourceDTO>(
    useCallback((resId, publishedAt) => api.updateResource(resId, { publishedAt }), []),
    loadDay,
    setError
  );

  const {
    deletingItem: deletingResource,
    deleting,
    requestDelete: setDeletingResource,
    cancelDelete,
    confirmDelete,
  } = useDeleteConfirm<ResourceDTO>(
    useCallback((resId) => api.deleteResource(resId), []),
    loadDay,
    setError,
    "Failed to delete resource"
  );

  const handleToggleDayPublish = async () => {
    if (!day) return;
    setTogglingDay(true);
    try {
      const isLive = getPublishStatus(day.publishedAt) === "published";
      await api.updateDay(day.id, { publishedAt: isLive ? null : PUBLISH_NOW });
      await loadDay();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update day");
    } finally {
      setTogglingDay(false);
    }
  };

  const handleMove = async (index: number, direction: "up" | "down") => {
    if (!day) return;
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= day.resources.length) return;
    const current = day.resources[index];
    const target = day.resources[targetIndex];
    try {
      await Promise.all([
        api.updateResource(current.id, { order: target.order }),
        api.updateResource(target.id, { order: current.order }),
      ]);
      await loadDay();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reorder resources");
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  if (error || !day) {
    return (
      <div className="space-y-4">
        <Link to="/admin" className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-400 hover:text-emerald-300">
          <ArrowLeft className="h-4 w-4" />
          Back to Class Days
        </Link>
        <AdminAlert tone="error">{error || "Day not found"}</AdminAlert>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="space-y-2 border-b border-zinc-800/80 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <Link to="/admin" className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-400 transition hover:border-emerald-700/70 hover:text-emerald-300">
              <ArrowLeft className="h-3.5 w-3.5" />
              Days
            </Link>
            <span className="rounded-md border border-emerald-700/60 bg-emerald-900 px-2 py-0.5 text-xs font-semibold text-emerald-100">
              Day {day.dayNumber}
            </span>
            <h1 className="truncate text-lg font-bold tracking-tight text-zinc-100 sm:text-xl">{day.title}</h1>
            <PublishStatusBadge publishedAt={day.publishedAt} busy={togglingDay} onClick={() => void handleToggleDayPublish()} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <AdminButton variant="secondary" onClick={() => setPullModalState({ open: true, resource: null })}>
              <DownloadCloud className="h-4 w-4 text-emerald-400" />
              Import from GitHub
            </AdminButton>
            <AdminButton variant="primary" onClick={() => { setEditingResource(null); setModalOpen(true); }}>
              <Plus className="h-4 w-4" />
              Add Resource
            </AdminButton>
          </div>
        </div>
        {day.summary && <p className="max-w-3xl text-xs leading-relaxed text-zinc-400 sm:text-sm">{day.summary}</p>}
      </div>

      {error && <AdminAlert tone="error" onDismiss={() => setError(null)}>{error}</AdminAlert>}

      {day.resources.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-12 text-center">
          <p className="font-medium text-zinc-100">No resources yet</p>
          <p className="mt-1 text-sm text-zinc-400">Add slides, videos, readings, code folders, or challenges for Day {day.dayNumber}.</p>
        </div>
      ) : (
        <div className="overflow-visible rounded-2xl border border-zinc-800 bg-zinc-900/70">
          <div className="divide-y divide-zinc-800/90">
            {day.resources.map((res, index) => {
              const hasFolder = (res.fileCount ?? 0) > 0;
              const canPushToGithub = res.type === "CODE" && (hasFolder || Boolean(res.content));
              const githubHref = res.githubRepoUrl
                ? res.githubPath
                  ? `${res.githubRepoUrl.replace(/\/+$/, "")}/tree/${encodeURIComponent(res.githubBranch || "main")}/${res.githubPath.split("/").map(encodeURIComponent).join("/")}`
                  : res.githubRepoUrl
                : null;

              return (
                <div key={res.id} className="flex flex-col justify-between gap-3 px-4 py-3.5 transition hover:bg-zinc-900 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ResourceBadge type={res.type} />
                      <span className="font-semibold text-zinc-100">{res.title}</span>
                    </div>
                    {res.description && <p className="mt-1 line-clamp-1 text-xs text-zinc-400">{res.description}</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-3">
                      {hasFolder ? (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                          <FolderCode className="h-3.5 w-3.5" />
                          Code folder ({res.fileCount} {res.fileCount === 1 ? "file" : "files"})
                          {res.runCommand && <span className="ml-1 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">{res.runCommand}</span>}
                        </span>
                      ) : res.url ? (
                        <a href={res.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-emerald-400 hover:underline">
                          <span className="min-w-0 max-w-full truncate sm:max-w-md">{res.url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      ) : res.content ? (
                        <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                          <Code2 className="h-3.5 w-3.5 text-emerald-400" />
                          Pasted code ({res.content.split("\n").length} lines)
                        </span>
                      ) : null}

                      {githubHref && (
                        <a href={githubHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-950 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-emerald-700 hover:text-emerald-300">
                          <GitBranch className="h-3 w-3 text-emerald-400" />
                          <span>{res.githubPath || "GitHub"}{res.githubCommitSha ? ` (${res.githubCommitSha.slice(0, 7)})` : ""}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <PublishStatusBadge publishedAt={res.publishedAt} busy={togglingId === res.id} onClick={() => void togglePublish(res)} />

                    {res.type === "CODE" && (
                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                        <AdminButton variant="secondary" size="sm" onClick={() => setOpenGithubMenuId((prev) => (prev === res.id ? null : res.id))}>
                          <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                          GitHub
                          <ChevronDown className="h-3 w-3 opacity-70" />
                        </AdminButton>
                        {openGithubMenuId === res.id && (
                          <div className="absolute top-full right-0 z-20 mt-1 w-44 rounded-xl border border-zinc-800 bg-zinc-900 p-1 shadow-xl">
                            <button type="button" onClick={() => { setOpenGithubMenuId(null); setPullModalState({ open: true, resource: res }); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-zinc-200 transition hover:bg-zinc-800">
                              <DownloadCloud className="h-3.5 w-3.5 text-emerald-400" />
                              Pull latest
                            </button>
                            {canPushToGithub && (
                              <button type="button" onClick={() => { setOpenGithubMenuId(null); setPushModalResource(res); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-zinc-200 transition hover:bg-zinc-800">
                                <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                                Push to GitHub
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="inline-flex overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
                      <button type="button" disabled={index === 0} onClick={() => void handleMove(index, "up")} title="Move up" aria-label="Move up" className="flex h-8 w-7 items-center justify-center text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-25">
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" disabled={index === day.resources.length - 1} onClick={() => void handleMove(index, "down")} title="Move down" aria-label="Move down" className="flex h-8 w-7 items-center justify-center border-l border-zinc-800 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-25">
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <AdminButton variant="ghost" size="icon" onClick={() => { setEditingResource(res); setModalOpen(true); }} title="Edit resource" aria-label={`Edit ${res.title}`}>
                      <Pencil className="h-4 w-4" />
                    </AdminButton>
                    <AdminButton variant="ghost" size="icon" onClick={() => setDeletingResource(res)} title="Delete resource" aria-label={`Delete ${res.title}`} className="text-zinc-500 hover:bg-red-950/60 hover:text-red-300">
                      <Trash2 className="h-4 w-4" />
                    </AdminButton>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ResourceFormModal
        open={modalOpen}
        day={day}
        editingResource={editingResource}
        githubStatus={githubStatus}
        onClose={() => setModalOpen(false)}
        onSaved={loadDay}
        onResourceCreated={setEditingResource}
      />

      <ConfirmDialog
        open={Boolean(deletingResource)}
        title="Delete resource?"
        message={deletingResource ? `This will permanently delete "${deletingResource.title}" from Day ${day.dayNumber}.` : ""}
        confirmLabel="Delete Resource"
        loading={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={cancelDelete}
      />

      {pushModalResource && (
        <PushToGithubModal
          resource={pushModalResource}
          dayNumber={day.dayNumber}
          githubStatus={githubStatus}
          onClose={() => setPushModalResource(null)}
          onPushed={() => { void loadDay(); }}
        />
      )}

      {pullModalState.open && (
        <PullFromGithubModal
          resource={pullModalState.resource}
          dayId={day.id}
          dayNumber={day.dayNumber}
          githubStatus={githubStatus}
          onClose={() => setPullModalState({ open: false, resource: null })}
          onPulled={() => { void loadDay(); }}
        />
      )}
    </div>
  );
}
