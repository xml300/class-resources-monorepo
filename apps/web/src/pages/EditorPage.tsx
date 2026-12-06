import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  BookOpen,
  Code2,
  Copy,
  FolderInput,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type { MiniProjectDTO } from "@repo/shared";
import {
  ProjectWorkspace,
  type TemplateId,
} from "../components/ProjectWorkspace";
import {
  createEditorProject,
  deleteEditorProject,
  duplicateEditorProject,
  importMiniProjectToEditor,
  listEditorProjects,
  renameEditorProject,
  toWorkspaceProject,
  type EditorProjectRecord,
} from "../lib/editorProjects";
import { scanFileListFolder } from "../lib/folderUpload";
import { api } from "../lib/api";

export function EditorPage() {
  const { projectId } = useParams<{ projectId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const [projects, setProjects] = useState<EditorProjectRecord[]>(() =>
    listEditorProjects()
  );
  const [activeId, setActiveId] = useState<string>(() => {
    const initial = listEditorProjects();
    if (projectId && initial.some((p) => p.id === projectId)) {
      return projectId;
    }
    return initial[0].id;
  });

  // Modals & UI state
  const [showNewModal, setShowNewModal] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newTemplate, setNewTemplate] = useState<TemplateId>("node");

  const [showCourseModal, setShowCourseModal] = useState(false);
  const [courseProjects, setCourseProjects] = useState<MiniProjectDTO[]>([]);
  const [courseLoading, setCourseLoading] = useState(false);

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [menuOpen]);

  // Sync URL param changes
  useEffect(() => {
    if (projectId && projects.some((p) => p.id === projectId)) {
      setActiveId(projectId);
    }
  }, [projectId, projects]);

  // Support /editor?miniProject=<id> deep-link from ProjectDetailPage
  useEffect(() => {
    const miniProjectId = searchParams.get("miniProject");
    if (!miniProjectId) return;
    let cancelled = false;
    (async () => {
      try {
        const mp = await api.getPublicMiniProject(miniProjectId);
        if (cancelled) return;
        const imported = importMiniProjectToEditor(mp);
        setProjects(listEditorProjects());
        setActiveId(imported.id);
        setSearchParams({}, { replace: true });
        navigate(`/editor/${encodeURIComponent(imported.id)}`, {
          replace: true,
        });
      } catch {
        // ignore if mini project cannot be loaded
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [searchParams, setSearchParams, navigate]);

  const activeRecord = useMemo(
    () => projects.find((p) => p.id === activeId) ?? projects[0],
    [projects, activeId]
  );

  const workspaceProject = useMemo(
    () => toWorkspaceProject(activeRecord),
    [activeRecord]
  );

  const selectProject = (id: string) => {
    setActiveId(id);
    navigate(`/editor/${encodeURIComponent(id)}`, { replace: true });
  };

  const handleCreateProject = (e: FormEvent) => {
    e.preventDefault();
    const created = createEditorProject({
      title: newTitle.trim() || "New Project",
      template: newTemplate,
    });
    setProjects(listEditorProjects());
    setNewTitle("");
    setShowNewModal(false);
    selectProject(created.id);
  };

  const handleCommitRename = (e: FormEvent) => {
    e.preventDefault();
    if (!renameDraft.trim()) {
      setRenaming(false);
      return;
    }
    setProjects(renameEditorProject(activeRecord.id, renameDraft.trim()));
    setRenaming(false);
  };

  const handleDuplicate = () => {
    setMenuOpen(false);
    const { projects: next, created } = duplicateEditorProject(activeRecord.id);
    setProjects(next);
    if (created) selectProject(created.id);
  };

  const handleDelete = () => {
    setMenuOpen(false);
    if (
      !window.confirm(
        `Delete project "${activeRecord.title}" and its local workspace files?`
      )
    ) {
      return;
    }
    const next = deleteEditorProject(activeRecord.id);
    setProjects(next);
    selectProject(next[0].id);
  };

  const handleFolderSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const scan = await scanFileListFolder(files);
      if (scan.files.length === 0) {
        setImportStatus("No text/code files found in the selected folder.");
        return;
      }
      const hasHtml = scan.files.some((f) => f.path === "index.html");
      const hasExpress = scan.files.some(
        (f) => f.path === "package.json" && f.content.includes("express")
      );
      const template: TemplateId = hasExpress
        ? "express"
        : hasHtml
          ? "web"
          : "node";
      const created = createEditorProject({
        title: scan.folderName || "Imported Project",
        template,
        files: scan.files.map((f) => ({ path: f.path, content: f.content })),
      });
      setProjects(listEditorProjects());
      selectProject(created.id);
      setImportStatus(
        `Imported "${created.title}" (${scan.files.length} files).`
      );
      window.setTimeout(() => setImportStatus(null), 4000);
    } catch (err) {
      setImportStatus(
        err instanceof Error ? err.message : "Failed to import folder"
      );
    }
  };

  const openCoursePicker = async () => {
    setMenuOpen(false);
    setShowCourseModal(true);
    setCourseLoading(true);
    try {
      const list = await api.getPublicMiniProjects();
      setCourseProjects(list);
    } catch {
      setCourseProjects([]);
    } finally {
      setCourseLoading(false);
    }
  };

  const handleOpenCourseProject = (mp: MiniProjectDTO) => {
    const record = importMiniProjectToEditor(mp);
    setProjects(listEditorProjects());
    setShowCourseModal(false);
    selectProject(record.id);
  };

  return (
    <div className="flex min-h-[calc(100dvh-57px)] flex-col bg-[#111216] xl:h-[calc(100dvh-57px)] xl:overflow-hidden">
      {/* Flat Single-Row Project Strip */}
      <div className="flex h-11 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {renaming ? (
            <form onSubmit={handleCommitRename} className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => setRenaming(false)}
                className="w-44 rounded-md border border-emerald-600 bg-zinc-900 px-2 py-1 text-xs font-medium text-zinc-100 focus:outline-none sm:w-56"
              />
            </form>
          ) : (
            <select
              aria-label="Select editor project"
              value={activeRecord.id}
              onChange={(e) => selectProject(e.target.value)}
              className="max-w-[12rem] cursor-pointer truncate rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-semibold text-zinc-100 transition hover:bg-zinc-800 focus:outline-none sm:max-w-[18rem]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id} className="bg-zinc-900">
                  {p.title}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-700 px-2.5 text-xs font-medium text-white transition hover:bg-emerald-600"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </button>

          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Project actions"
              title="Project actions"
              className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 z-40 mt-1.5 w-48 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 py-1 shadow-xl">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setRenameDraft(activeRecord.title);
                    setRenaming(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 transition hover:bg-zinc-900"
                >
                  <Pencil className="h-3.5 w-3.5 text-zinc-400" />
                  Rename project
                </button>
                <button
                  type="button"
                  onClick={handleDuplicate}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 transition hover:bg-zinc-900"
                >
                  <Copy className="h-3.5 w-3.5 text-zinc-400" />
                  Duplicate project
                </button>
                <div className="my-1 border-t border-zinc-800/80" />
                <button
                  type="button"
                  onClick={() => void openCoursePicker()}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 transition hover:bg-zinc-900"
                >
                  <BookOpen className="h-3.5 w-3.5 text-sky-400" />
                  Course Projects
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    folderInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 transition hover:bg-zinc-900"
                >
                  <FolderInput className="h-3.5 w-3.5 text-amber-400" />
                  Import Folder
                </button>
                <div className="my-1 border-t border-zinc-800/80" />
                <button
                  type="button"
                  onClick={handleDelete}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-red-400 transition hover:bg-red-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete project
                </button>
              </div>
            )}
          </div>

          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hidden"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => {
              void handleFolderSelected(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {importStatus && (
        <div className="border-b border-emerald-800/70 bg-emerald-950/50 px-3 py-1.5 text-xs text-emerald-200">
          {importStatus}
        </div>
      )}

      {/* Full-Height Project IDE */}
      <ProjectWorkspace
        project={workspaceProject}
        fullHeight
        availableProjects={projects.map((p) => ({ id: p.id, title: p.title }))}
        onSelectProject={selectProject}
      />

      {/* New Project Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-bold text-zinc-100">
                  Create New Project
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="mt-4 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Project Name
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Weather API App"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Starter Template
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ["node", "Node.js", "Script & CLI"],
                      ["express", "Express API", "REST Server"],
                      ["web", "Web App", "HTML/CSS/JS"],
                    ] as const
                  ).map(([id, label, sub]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setNewTemplate(id)}
                      className={`rounded-xl border p-2.5 text-left transition ${
                        newTemplate === id
                          ? "border-emerald-500 bg-emerald-950/60 text-emerald-200"
                          : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
                      }`}
                    >
                      <div className="text-xs font-semibold">{label}</div>
                      <div className="text-[10px] text-zinc-400">{sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  Create Project
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Open Course Mini Project Modal */}
      {showCourseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-sky-400" />
                <h2 className="text-sm font-bold text-zinc-100">
                  Open Course Mini Project
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowCourseModal(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {courseLoading ? (
                <div className="py-8 text-center text-xs text-zinc-400">
                  Loading course projects...
                </div>
              ) : courseProjects.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">
                  No published course mini projects found.
                </div>
              ) : (
                courseProjects.map((mp) => (
                  <button
                    key={mp.id}
                    type="button"
                    onClick={() => handleOpenCourseProject(mp)}
                    className="flex w-full items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/80 p-3 text-left transition hover:border-emerald-700 hover:bg-zinc-900"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-zinc-100">
                        {mp.title}
                      </div>
                      {mp.summary && (
                        <p className="mt-0.5 line-clamp-2 text-xs text-zinc-400">
                          {mp.summary}
                        </p>
                      )}
                    </div>
                    {mp.day && (
                      <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                        Day {mp.day.dayNumber}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
