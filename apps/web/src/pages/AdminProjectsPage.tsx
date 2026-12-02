import { useEffect, useState, type FormEvent } from "react";
import {
  Clock,
  Pencil,
  Plus,
  Rocket,
  Trash2,
  Upload,
} from "lucide-react";
import {
  getPublishStatus,
  PROJECT_DIFFICULTIES,
  PROJECT_DIFFICULTY_LABELS,
  type DayWithResourcesDTO,
  type MiniProjectDTO,
  type MiniProjectMilestone,
  type ProjectDifficulty,
} from "@repo/shared";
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
  adminSelectClass,
  adminTextareaClass,
} from "../components/admin/AdminUI";

interface ProjectFormState {
  title: string;
  summary: string;
  instructions: string;
  milestones: MiniProjectMilestone[];
  starterRepoUrl: string;
  demoUrl: string;
  specUrl: string;
  solutionUrl: string;
  attachmentUrl: string;
  dayId: string;
  difficulty: ProjectDifficulty;
  estimatedMinutes: string;
  tagsText: string;
  dueDate: string;
  order: number;
  publishedAt: string | null;
}

type ModalTab = "details" | "brief" | "links";

const emptyForm = (nextOrder: number): ProjectFormState => ({
  title: "",
  summary: "",
  instructions: "",
  milestones: [],
  starterRepoUrl: "",
  demoUrl: "",
  specUrl: "",
  solutionUrl: "",
  attachmentUrl: "",
  dayId: "",
  difficulty: "INTERMEDIATE",
  estimatedMinutes: "",
  tagsText: "",
  dueDate: "",
  order: nextOrder,
  publishedAt: new Date().toISOString(),
});

export function AdminProjectsPage() {
  const [projects, setProjects] = useState<MiniProjectDTO[]>([]);
  const [days, setDays] = useState<DayWithResourcesDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<ModalTab>("details");
  const [editing, setEditing] = useState<MiniProjectDTO | null>(null);
  const [form, setForm] = useState<ProjectFormState>(() => emptyForm(1));
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingProject, setDeletingProject] =
    useState<MiniProjectDTO | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = async () => {
    try {
      setLoading(true);
      const [projData, daysData] = await Promise.all([
        api.getAdminMiniProjects(),
        api.getAdminDays(),
      ]);
      setProjects(projData);
      setDays(daysData);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load mini projects"
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const openCreateModal = () => {
    const nextOrder =
      projects.length > 0 ? Math.max(...projects.map((p) => p.order)) + 1 : 1;
    setEditing(null);
    setModalTab("details");
    setForm(emptyForm(nextOrder));
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (project: MiniProjectDTO) => {
    setEditing(project);
    setModalTab("details");
    setForm({
      title: project.title,
      summary: project.summary ?? "",
      instructions: project.instructions ?? "",
      milestones: project.milestones.map((m) => ({ ...m })),
      starterRepoUrl: project.starterRepoUrl ?? "",
      demoUrl: project.demoUrl ?? "",
      specUrl: project.specUrl ?? "",
      solutionUrl: project.solutionUrl ?? "",
      attachmentUrl: project.attachmentUrl ?? "",
      dayId: project.dayId ?? "",
      difficulty: project.difficulty,
      estimatedMinutes: project.estimatedMinutes
        ? String(project.estimatedMinutes)
        : "",
      tagsText: project.tags.join(", "),
      dueDate: project.dueDate ? project.dueDate.slice(0, 10) : "",
      order: project.order,
      publishedAt: project.publishedAt,
    });
    setFormError(null);
    setModalOpen(true);
  };

  const handleFileUpload = async (file: File) => {
    setUploading(true);
    setFormError(null);
    try {
      const uploaded = await api.uploadFile(file);
      setForm((prev) => ({ ...prev, attachmentUrl: uploaded.url }));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const addMilestone = () => {
    setForm((prev) => ({
      ...prev,
      milestones: [
        ...prev.milestones,
        {
          id: `m-${Date.now()}-${prev.milestones.length + 1}`,
          title: "",
          description: "",
        },
      ],
    }));
  };

  const updateMilestone = (
    idx: number,
    patch: Partial<MiniProjectMilestone>
  ) => {
    setForm((prev) => ({
      ...prev,
      milestones: prev.milestones.map((m, i) =>
        i === idx ? { ...m, ...patch } : m
      ),
    }));
  };

  const removeMilestone = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      milestones: prev.milestones.filter((_, i) => i !== idx),
    }));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      setModalTab("details");
      setFormError("Project title is required.");
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      const tags = form.tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const milestones = form.milestones
        .filter((m) => m.title.trim().length > 0)
        .map((m) => ({
          id: m.id,
          title: m.title.trim(),
          description: m.description?.trim() || null,
        }));

      const payload = {
        title: form.title,
        summary: form.summary || null,
        instructions: form.instructions || null,
        milestones,
        starterRepoUrl: form.starterRepoUrl || null,
        demoUrl: form.demoUrl || null,
        specUrl: form.specUrl || null,
        solutionUrl: form.solutionUrl || null,
        attachmentUrl: form.attachmentUrl || null,
        dayId: form.dayId || null,
        difficulty: form.difficulty,
        estimatedMinutes: form.estimatedMinutes
          ? Number(form.estimatedMinutes)
          : null,
        tags,
        dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : null,
        order: Number(form.order) || 0,
        publishedAt: form.publishedAt,
      };

      if (editing) {
        await api.updateMiniProject(editing.id, payload);
      } else {
        await api.createMiniProject(payload);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Failed to save mini project"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePublish = async (project: MiniProjectDTO) => {
    setTogglingId(project.id);
    try {
      const isLive = getPublishStatus(project.publishedAt) === "published";
      await api.updateMiniProject(project.id, {
        publishedAt: isLive ? null : new Date().toISOString(),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status");
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingProject) return;
    setDeleting(true);
    try {
      await api.deleteMiniProject(deletingProject.id);
      setDeletingProject(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete mini project"
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Compact Borderless Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/80 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-100 sm:text-2xl">
            Mini Projects
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400 sm:text-sm">
            Create hands-on projects with markdown briefs, milestones, and
            scheduled publishing.
          </p>
        </div>
        <AdminButton variant="primary" onClick={openCreateModal}>
          <Plus className="h-4 w-4" />
          Add Mini Project
        </AdminButton>
      </div>

      {error && (
        <AdminAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </AdminAlert>
      )}

      {loading ? (
        <div className="flex min-h-[40vh] items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/50 p-12 text-center">
          <Rocket className="mx-auto h-10 w-10 text-zinc-500" />
          <p className="mt-3 font-medium text-zinc-100">
            No mini projects created yet
          </p>
          <p className="mt-1 text-sm text-zinc-400">
            Click &ldquo;Add Mini Project&rdquo; to create your first project.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/70">
          <div className="divide-y divide-zinc-800/90">
            {projects.map((project) => (
              <div
                key={project.id}
                className="flex flex-col justify-between gap-3 px-5 py-4 transition hover:bg-zinc-900 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-xs font-semibold text-zinc-200">
                      {PROJECT_DIFFICULTY_LABELS[project.difficulty]}
                    </span>
                    {project.day && (
                      <span className="rounded-md border border-emerald-800/60 bg-emerald-950/70 px-2 py-0.5 text-xs font-medium text-emerald-300">
                        Day {project.day.dayNumber}
                      </span>
                    )}
                    <h2 className="truncate text-base font-semibold text-zinc-100">
                      {project.title}
                    </h2>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
                    {project.estimatedMinutes && (
                      <span className="inline-flex items-center gap-1 text-zinc-400">
                        <Clock className="h-3 w-3" />~{project.estimatedMinutes}{" "}
                        min
                      </span>
                    )}
                    <span>
                      {project.milestones.length}{" "}
                      {project.milestones.length === 1
                        ? "milestone"
                        : "milestones"}
                    </span>
                    {project.summary && (
                      <span className="hidden truncate text-zinc-500 md:inline">
                        · {project.summary}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <PublishStatusBadge
                    publishedAt={project.publishedAt}
                    busy={togglingId === project.id}
                    onClick={() => void handleTogglePublish(project)}
                  />

                  <AdminButton
                    variant="ghost"
                    size="icon"
                    onClick={() => openEditModal(project)}
                    title="Edit mini project"
                    aria-label={`Edit ${project.title}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </AdminButton>

                  <AdminButton
                    variant="ghost"
                    size="icon"
                    onClick={() => setDeletingProject(project)}
                    title="Delete mini project"
                    aria-label={`Delete ${project.title}`}
                    className="text-zinc-500 hover:bg-red-950/60 hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </AdminButton>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tabbed Create / Edit Mini Project Modal */}
      <AdminModal
        open={modalOpen}
        title={editing ? `Edit: ${editing.title}` : "Add Mini Project"}
        maxWidthClass="max-w-2xl"
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          {/* Modal Section Tabs */}
          <div className="flex shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950/50 px-6 py-2">
            {(
              [
                { id: "details", label: "Details" },
                {
                  id: "brief",
                  label: `Brief & Milestones${form.milestones.length > 0 ? ` (${form.milestones.length})` : ""}`,
                },
                { id: "links", label: "Links & Visibility" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setModalTab(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  modalTab === tab.id
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            {formError && (
              <AdminAlert tone="error" onDismiss={() => setFormError(null)}>
                {formError}
              </AdminAlert>
            )}

            {modalTab === "details" && (
              <>
                <div>
                  <label className={adminLabelClass}>Project Title</label>
                  <input
                    type="text"
                    required
                    value={form.title}
                    onChange={(e) =>
                      setForm({ ...form, title: e.target.value })
                    }
                    placeholder="e.g., Build a RESTful Task API"
                    className={adminInputClass}
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className={adminLabelClass}>Difficulty</label>
                    <select
                      value={form.difficulty}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          difficulty: e.target.value as ProjectDifficulty,
                        })
                      }
                      className={adminSelectClass}
                    >
                      {PROJECT_DIFFICULTIES.map((d) => (
                        <option key={d} value={d}>
                          {PROJECT_DIFFICULTY_LABELS[d]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={adminLabelClass}>
                      Assign to Day (optional)
                    </label>
                    <select
                      value={form.dayId}
                      onChange={(e) =>
                        setForm({ ...form, dayId: e.target.value })
                      }
                      className={adminSelectClass}
                    >
                      <option value="">Unassigned</option>
                      {days.map((d) => (
                        <option key={d.id} value={d.id}>
                          Day {d.dayNumber}: {d.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={adminLabelClass}>
                      Est. Minutes (optional)
                    </label>
                    <input
                      type="number"
                      min={5}
                      value={form.estimatedMinutes}
                      onChange={(e) =>
                        setForm({ ...form, estimatedMinutes: e.target.value })
                      }
                      placeholder="45"
                      className={adminInputClass}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className={adminLabelClass}>
                      Tags (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={form.tagsText}
                      onChange={(e) =>
                        setForm({ ...form, tagsText: e.target.value })
                      }
                      placeholder="node, express, rest-api"
                      className={adminInputClass}
                    />
                  </div>

                  <div>
                    <label className={adminLabelClass}>
                      Due Date (optional)
                    </label>
                    <input
                      type="date"
                      value={form.dueDate}
                      onChange={(e) =>
                        setForm({ ...form, dueDate: e.target.value })
                      }
                      className={adminInputClass}
                    />
                  </div>
                </div>

                <div>
                  <label className={adminLabelClass}>Summary (optional)</label>
                  <textarea
                    rows={3}
                    value={form.summary}
                    onChange={(e) =>
                      setForm({ ...form, summary: e.target.value })
                    }
                    placeholder="Short elevator pitch shown on the day card..."
                    className={adminTextareaClass}
                  />
                </div>
              </>
            )}

            {modalTab === "brief" && (
              <>
                <div>
                  <label className={adminLabelClass}>
                    Instructions (Markdown)
                  </label>
                  <textarea
                    rows={8}
                    value={form.instructions}
                    onChange={(e) =>
                      setForm({ ...form, instructions: e.target.value })
                    }
                    placeholder="## Overview&#10;Write detailed project requirements in Markdown..."
                    className={`${adminTextareaClass} font-mono text-xs leading-relaxed`}
                  />
                </div>

                <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-200">
                      Milestones Checklist
                    </span>
                    <AdminButton
                      variant="secondary"
                      size="sm"
                      onClick={addMilestone}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Milestone
                    </AdminButton>
                  </div>

                  {form.milestones.length === 0 ? (
                    <p className="py-2 text-xs text-zinc-500">
                      No milestones yet. Add checkpoints students can check off
                      as they build.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {form.milestones.map((m, idx) => (
                        <div
                          key={m.id}
                          className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 p-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-2">
                            <input
                              type="text"
                              value={m.title}
                              onChange={(e) =>
                                updateMilestone(idx, { title: e.target.value })
                              }
                              placeholder={`Milestone ${idx + 1} title`}
                              className={adminInputClass}
                            />
                            <input
                              type="text"
                              value={m.description ?? ""}
                              onChange={(e) =>
                                updateMilestone(idx, {
                                  description: e.target.value,
                                })
                              }
                              placeholder="Optional description or acceptance criteria"
                              className={`${adminInputClass} text-xs`}
                            />
                          </div>
                          <AdminButton
                            variant="ghost"
                            size="icon"
                            onClick={() => removeMilestone(idx)}
                            title="Remove milestone"
                            className="text-zinc-500 hover:bg-red-950/60 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </AdminButton>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {modalTab === "links" && (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className={adminLabelClass}>
                      Starter Repo URL (optional)
                    </label>
                    <input
                      type="url"
                      value={form.starterRepoUrl}
                      onChange={(e) =>
                        setForm({ ...form, starterRepoUrl: e.target.value })
                      }
                      placeholder="https://github.com/..."
                      className={adminInputClass}
                    />
                  </div>
                  <div>
                    <label className={adminLabelClass}>
                      Live Demo URL (optional)
                    </label>
                    <input
                      type="url"
                      value={form.demoUrl}
                      onChange={(e) =>
                        setForm({ ...form, demoUrl: e.target.value })
                      }
                      placeholder="https://..."
                      className={adminInputClass}
                    />
                  </div>
                  <div>
                    <label className={adminLabelClass}>
                      Spec / Rubric URL (optional)
                    </label>
                    <input
                      type="url"
                      value={form.specUrl}
                      onChange={(e) =>
                        setForm({ ...form, specUrl: e.target.value })
                      }
                      placeholder="https://..."
                      className={adminInputClass}
                    />
                  </div>
                  <div>
                    <label className={adminLabelClass}>
                      Reference Solution URL (optional)
                    </label>
                    <input
                      type="url"
                      value={form.solutionUrl}
                      onChange={(e) =>
                        setForm({ ...form, solutionUrl: e.target.value })
                      }
                      placeholder="https://..."
                      className={adminInputClass}
                    />
                  </div>
                </div>

                <div>
                  <label className={adminLabelClass}>
                    Starter Files Attachment (optional)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={form.attachmentUrl}
                      onChange={(e) =>
                        setForm({ ...form, attachmentUrl: e.target.value })
                      }
                      placeholder="https://... or upload an archive"
                      className={`${adminInputClass} flex-1`}
                    />
                    <label className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800">
                      <Upload className="h-3.5 w-3.5 text-emerald-400" />
                      {uploading ? "Uploading..." : "Upload"}
                      <input
                        type="file"
                        className="hidden"
                        disabled={uploading}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleFileUpload(file);
                        }}
                      />
                    </label>
                  </div>
                </div>

                <PublishControl
                  value={form.publishedAt}
                  onChange={(nextIso) =>
                    setForm({ ...form, publishedAt: nextIso })
                  }
                />
              </>
            )}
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
              disabled={uploading}
            >
              {editing ? "Save Changes" : "Create Project"}
            </AdminButton>
          </div>
        </form>
      </AdminModal>

      <ConfirmDialog
        open={Boolean(deletingProject)}
        title="Delete mini project?"
        message={
          deletingProject
            ? `This will permanently delete "${deletingProject.title}".`
            : ""
        }
        confirmLabel="Delete Project"
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeletingProject(null)}
      />
    </div>
  );
}
