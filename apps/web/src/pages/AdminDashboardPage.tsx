import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { getPublishStatus, type DayWithResourcesDTO } from "@repo/shared";
import { api } from "../lib/api";
import {
  PublishControl,
  PublishStatusBadge,
} from "../components/PublishControl";
import {
  AdminAlert,
  AdminButton,
  AdminModal,
  ConfirmDialog,
  adminInputClass,
  adminLabelClass,
  adminTextareaClass,
} from "../components/admin/AdminUI";

interface DayFormState {
  dayNumber: number;
  title: string;
  date: string;
  summary: string;
  publishedAt: string | null;
  password: string;
  clearPassword: boolean;
}

export function AdminDashboardPage() {
  const [days, setDays] = useState<DayWithResourcesDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingDay, setEditingDay] = useState<DayWithResourcesDTO | null>(
    null
  );
  const [form, setForm] = useState<DayFormState>({
    dayNumber: 1,
    title: "",
    date: "",
    summary: "",
    publishedAt: new Date().toISOString(),
    password: "",
    clearPassword: false,
  });
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingDay, setDeletingDay] = useState<DayWithResourcesDTO | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const syncMenuRef = useRef<HTMLDivElement | null>(null);

  const loadDays = async () => {
    try {
      setLoading(true);
      const data = await api.getAdminDays();
      setDays(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load days");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDays();
  }, []);

  useEffect(() => {
    if (!syncMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        syncMenuRef.current &&
        !syncMenuRef.current.contains(e.target as Node)
      ) {
        setSyncMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [syncMenuOpen]);

  const openCreateModal = () => {
    const nextNum =
      days.length > 0 ? Math.max(...days.map((d) => d.dayNumber)) + 1 : 1;
    setEditingDay(null);
    setShowPassword(false);
    setForm({
      dayNumber: nextNum,
      title: "",
      date: "",
      summary: "",
      publishedAt: new Date().toISOString(),
      password: "",
      clearPassword: false,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (day: DayWithResourcesDTO) => {
    setEditingDay(day);
    setShowPassword(false);
    setForm({
      dayNumber: day.dayNumber,
      title: day.title,
      date: day.date ? day.date.slice(0, 10) : "",
      summary: day.summary ?? "",
      publishedAt: day.publishedAt,
      password: "",
      clearPassword: false,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        title: form.title,
        date: form.date ? new Date(form.date).toISOString() : null,
        summary: form.summary || null,
        publishedAt: form.publishedAt,
      };
      if (!editingDay) {
        payload.dayNumber = Number(form.dayNumber);
      }
      if (form.clearPassword) {
        payload.password = null;
      } else if (form.password.trim().length > 0) {
        payload.password = form.password.trim();
      }

      if (editingDay) {
        await api.updateDay(editingDay.id, payload);
      } else {
        await api.createDay(payload as Parameters<typeof api.createDay>[0]);
      }
      setModalOpen(false);
      await loadDays();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save day");
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePublish = async (day: DayWithResourcesDTO) => {
    setTogglingId(day.id);
    try {
      const isLive = getPublishStatus(day.publishedAt) === "published";
      await api.updateDay(day.id, {
        publishedAt: isLive ? null : new Date().toISOString(),
      });
      await loadDays();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status");
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingDay) return;
    setDeleting(true);
    try {
      await api.deleteDay(deletingDay.id);
      setDeletingDay(null);
      await loadDays();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete day");
    } finally {
      setDeleting(false);
    }
  };

  const handleSyncMaterials = async (force = false) => {
    setSyncMenuOpen(false);
    setError(null);
    setSyncMessage(null);
    setSyncWarnings([]);
    setSyncing(true);
    try {
      const result = await api.syncMaterials({ force });
      setSyncMessage(
        `Synced from Google Drive in ${(result.durationMs / 1000).toFixed(1)}s: ` +
          `${result.scannedFiles} scanned, ${result.downloadedFiles} downloaded, ${result.skippedUnchanged} unchanged; ` +
          `${result.daysCreated} day(s) created; ` +
          `${result.resourcesCreated} resource(s) created, ${result.resourcesUpdated} updated; ` +
          `${result.miniProjectsCreated} mini-project(s) created, ${result.miniProjectsUpdated} updated.`
      );
      setSyncWarnings(result.warnings ?? []);
      await loadDays();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to sync materials"
      );
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Compact Borderless Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/80 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100 sm:text-2xl">
            Class Days
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400 sm:text-sm">
            Select any day to manage its resources, or sync new materials from
            Google Drive.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Split Sync Drive Button */}
          <div ref={syncMenuRef} className="relative inline-flex">
            <button
              type="button"
              onClick={() => void handleSyncMaterials(false)}
              disabled={syncing}
              className="inline-flex h-9 items-center gap-2 rounded-l-lg border border-zinc-700/90 bg-zinc-900 px-3.5 text-sm font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-emerald-400 ${syncing ? "animate-spin" : ""}`}
              />
              {syncing ? "Syncing..." : "Sync Drive"}
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={() => setSyncMenuOpen((prev) => !prev)}
              aria-label="More sync options"
              aria-expanded={syncMenuOpen}
              className="inline-flex h-9 items-center rounded-r-lg border border-l-0 border-zinc-700/90 bg-zinc-900 px-2 text-zinc-400 transition hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>

            {syncMenuOpen && (
              <div className="absolute top-full right-0 z-20 mt-1.5 w-64 rounded-xl border border-zinc-800 bg-zinc-900 p-1.5 shadow-xl">
                <button
                  type="button"
                  onClick={() => void handleSyncMaterials(true)}
                  className="w-full rounded-lg px-3 py-2 text-left transition hover:bg-zinc-800"
                >
                  <p className="text-xs font-semibold text-zinc-100">
                    Force full re-sync
                  </p>
                  <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                    Ignore checksums and re-download every file from Drive.
                  </p>
                </button>
              </div>
            )}
          </div>

          <AdminButton variant="primary" onClick={openCreateModal}>
            <Plus className="h-4 w-4" />
            Add Day
          </AdminButton>
        </div>
      </div>

      {syncMessage && (
        <AdminAlert tone="success" onDismiss={() => setSyncMessage(null)}>
          {syncMessage}
        </AdminAlert>
      )}

      {syncWarnings.length > 0 && (
        <AdminAlert
          tone="warning"
          title={`Sync warnings (${syncWarnings.length})`}
          onDismiss={() => setSyncWarnings([])}
        >
          <ul className="list-disc space-y-1 pl-4">
            {syncWarnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </AdminAlert>
      )}

      {error && (
        <AdminAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </AdminAlert>
      )}

      {loading ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
        </div>
      ) : days.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-12 text-center">
          <p className="font-medium text-zinc-100">No days created yet</p>
          <p className="mt-1 text-sm text-zinc-400">
            Click &ldquo;Add Day&rdquo; or &ldquo;Sync Drive&rdquo; to populate
            your first class session.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/70">
          <div className="divide-y divide-zinc-800/90">
            {days.map((day) => (
              <div
                key={day.id}
                className="group flex flex-col justify-between gap-3 px-5 py-4 transition hover:bg-zinc-900 sm:flex-row sm:items-center"
              >
                <Link
                  to={`/admin/days/${day.id}`}
                  className="min-w-0 flex-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-md border border-emerald-700/60 bg-emerald-900/90 px-2 py-0.5 text-xs font-semibold text-emerald-100">
                      Day {day.dayNumber}
                    </span>
                    <h2 className="truncate text-base font-semibold text-zinc-100 transition group-hover:text-emerald-300">
                      {day.title}
                    </h2>
                    {day.hasPassword && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-800/70 bg-amber-950/70 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                        <Lock className="h-3 w-3" />
                        Protected
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                    {day.date && (
                      <span className="inline-flex items-center gap-1 text-zinc-400">
                        <Calendar className="h-3 w-3" />
                        {new Date(day.date).toLocaleDateString()}
                      </span>
                    )}
                    <span>
                      {day.resources.length}{" "}
                      {day.resources.length === 1 ? "resource" : "resources"}
                    </span>
                    {day.summary && (
                      <span className="hidden truncate text-zinc-500 md:inline">
                        · {day.summary}
                      </span>
                    )}
                  </div>
                </Link>

                <div className="flex shrink-0 items-center gap-1.5">
                  <PublishStatusBadge
                    publishedAt={day.publishedAt}
                    busy={togglingId === day.id}
                    onClick={() => void handleTogglePublish(day)}
                  />

                  <AdminButton
                    variant="ghost"
                    size="icon"
                    onClick={() => openEditModal(day)}
                    title="Edit day settings"
                    aria-label={`Edit Day ${day.dayNumber}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </AdminButton>

                  <AdminButton
                    variant="ghost"
                    size="icon"
                    onClick={() => setDeletingDay(day)}
                    title="Delete day"
                    aria-label={`Delete Day ${day.dayNumber}`}
                    className="text-zinc-500 hover:bg-red-950/60 hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </AdminButton>

                  <Link
                    to={`/admin/days/${day.id}`}
                    aria-label={`Manage Day ${day.dayNumber} resources`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-800 hover:text-emerald-300"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create / Edit Day Modal */}
      <AdminModal
        open={modalOpen}
        title={editingDay ? `Edit Day ${editingDay.dayNumber}` : "Add New Day"}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            {formError && (
              <AdminAlert tone="error" onDismiss={() => setFormError(null)}>
                {formError}
              </AdminAlert>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {!editingDay && (
                <div>
                  <label className={adminLabelClass}>Day #</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={form.dayNumber}
                    onChange={(e) =>
                      setForm({ ...form, dayNumber: Number(e.target.value) })
                    }
                    className={adminInputClass}
                  />
                </div>
              )}
              <div className={editingDay ? "sm:col-span-3" : "sm:col-span-2"}>
                <label className={adminLabelClass}>Date (optional)</label>
                <input
                  type="date"
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  className={adminInputClass}
                />
              </div>
            </div>

            <div>
              <label className={adminLabelClass}>Title</label>
              <input
                type="text"
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g., Introduction to React Router"
                className={adminInputClass}
              />
            </div>

            <div>
              <label className={adminLabelClass}>Summary (optional)</label>
              <textarea
                rows={3}
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
                placeholder="Brief overview of topics covered today..."
                className={adminTextareaClass}
              />
            </div>

            <PublishControl
              value={form.publishedAt}
              onChange={(nextIso) => setForm({ ...form, publishedAt: nextIso })}
            />

            <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
              <label className={adminLabelClass}>
                Access Password (optional)
              </label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  disabled={form.clearPassword}
                  value={form.password}
                  onChange={(e) =>
                    setForm({ ...form, password: e.target.value })
                  }
                  placeholder={
                    editingDay?.hasPassword
                      ? "Leave blank to keep existing password"
                      : "Set a password to lock this day..."
                  }
                  className={`${adminInputClass} pr-9`}
                />
                <button
                  type="button"
                  disabled={form.clearPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200 disabled:opacity-40"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {editingDay?.hasPassword && (
                <label className="flex items-center gap-2 text-xs text-zinc-400">
                  <input
                    type="checkbox"
                    checked={form.clearPassword}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        clearPassword: e.target.checked,
                        password: e.target.checked ? "" : form.password,
                      })
                    }
                    className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-emerald-600"
                  />
                  Remove password protection
                </label>
              )}
            </div>
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-zinc-800 px-6 py-3.5">
            <AdminButton
              variant="secondary"
              size="sm"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </AdminButton>
            <AdminButton
              type="submit"
              variant="primary"
              size="sm"
              loading={saving}
            >
              {editingDay ? "Save Changes" : "Create Day"}
            </AdminButton>
          </div>
        </form>
      </AdminModal>

      <ConfirmDialog
        open={Boolean(deletingDay)}
        title={
          deletingDay ? `Delete Day ${deletingDay.dayNumber}?` : "Delete Day?"
        }
        message={
          deletingDay
            ? `This will permanently delete "${deletingDay.title}" and all ${deletingDay.resources.length} associated resource(s).`
            : ""
        }
        confirmLabel="Delete Day"
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingDay(null)}
      />
    </div>
  );
}
