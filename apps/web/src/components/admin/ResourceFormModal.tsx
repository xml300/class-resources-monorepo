import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Code2, FolderCode, FolderUp, GitBranch, Link2, Terminal, Upload } from "lucide-react";
import {
  CODE_LANGUAGES,
  CODE_LANGUAGE_LABELS,
  PUBLISH_NOW,
  RESOURCE_TYPES,
  RESOURCE_TYPE_LABELS,
  inferCodeLanguage,
  type DayWithResourcesDTO,
  type GithubStatusDTO,
  type ResourceDTO,
  type ResourceType,
} from "@repo/shared";
import { api } from "../../lib/api";
import {
  formatBytes,
  scanDroppedFolder,
  scanFileListFolder,
  slugifyFolderName,
  type ScannedFolderFile,
  type SkippedFolderFile,
} from "../../lib/folderUpload";
import { CodeMirrorEditor } from "../CodeMirrorEditor";
import { PublishControl } from "../PublishControl";
import {
  AdminAlert,
  AdminButton,
  AdminModal,
  adminInputClass,
  adminLabelClass,
  adminSelectClass,
  adminTextareaClass,
} from "./AdminUI";

interface ResourceFormState {
  title: string;
  description: string;
  type: ResourceType;
  url: string;
  content: string;
  language: string;
  filename: string;
  runCommand: string;
  githubRepoUrl: string;
  githubBranch: string;
  githubPath: string;
  pushToGithubOnSave: boolean;
  codeInputMode: "link" | "paste" | "folder";
  publishedAt: string | null;
}

const CODE_MODES = [
  { id: "link", label: "URL / File", Icon: Link2 },
  { id: "paste", label: "Paste Code", Icon: Code2 },
  { id: "folder", label: "Code Folder", Icon: FolderUp },
] as const;

interface ResourceFormModalProps {
  open: boolean;
  day: DayWithResourcesDTO;
  editingResource: ResourceDTO | null;
  githubStatus: GithubStatusDTO | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onResourceCreated?: (res: ResourceDTO) => void;
}

function buildInitialForm(res: ResourceDTO | null, gh: GithubStatusDTO | null): ResourceFormState {
  if (!res) {
    return {
      title: "",
      description: "",
      type: "SLIDES",
      url: "",
      content: "",
      language: "",
      filename: "",
      runCommand: "",
      githubRepoUrl: gh?.defaultRepoUrl ?? "",
      githubBranch: gh?.defaultBranch ?? "main",
      githubPath: "",
      pushToGithubOnSave: false,
      codeInputMode: "link",
      publishedAt: PUBLISH_NOW,
    };
  }
  const hasFolder = res.type === "CODE" && (res.fileCount ?? 0) > 0;
  const hasPastedCode = res.type === "CODE" && !hasFolder && Boolean(res.content) && !res.url;
  return {
    title: res.title,
    description: res.description ?? "",
    type: res.type,
    url: res.url ?? "",
    content: res.content ?? "",
    language: res.language ?? "",
    filename: res.filename ?? "",
    runCommand: res.runCommand ?? "",
    githubRepoUrl: res.githubRepoUrl ?? gh?.defaultRepoUrl ?? "",
    githubBranch: res.githubBranch ?? gh?.defaultBranch ?? "main",
    githubPath: res.githubPath ?? "",
    pushToGithubOnSave: false,
    codeInputMode: hasFolder ? "folder" : hasPastedCode ? "paste" : "link",
    publishedAt: res.publishedAt,
  };
}

export function ResourceFormModal({
  open,
  day,
  editingResource,
  githubStatus,
  onClose,
  onSaved,
  onResourceCreated,
}: ResourceFormModalProps) {
  const [form, setForm] = useState<ResourceFormState>(() => buildInitialForm(editingResource, githubStatus));
  const [folderFiles, setFolderFiles] = useState<ScannedFolderFile[]>([]);
  const [skippedFiles, setSkippedFiles] = useState<SkippedFolderFile[]>([]);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [loadingExistingFiles, setLoadingExistingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(buildInitialForm(editingResource, githubStatus));
    setFolderFiles([]);
    setSkippedFiles([]);
    setFormError(null);

    if (editingResource && editingResource.type === "CODE" && (editingResource.fileCount ?? 0) > 0) {
      let cancelled = false;
      setLoadingExistingFiles(true);
      api
        .getAdminResourceFiles(editingResource.id)
        .then((existing) => {
          if (!cancelled) {
            setFolderFiles(existing.map((f) => ({ path: f.path, content: f.content, language: f.language, sizeBytes: f.sizeBytes, selected: true })));
          }
        })
        .catch((err) => {
          if (!cancelled) setFormError(err instanceof Error ? err.message : "Failed to load folder files");
        })
        .finally(() => {
          if (!cancelled) setLoadingExistingFiles(false);
        });
      return () => { cancelled = true; };
    }
  }, [open, editingResource, githubStatus]);

  const applyScanned = (folderName: string, files: ScannedFolderFile[], skipped: SkippedFolderFile[], suggestedRunCommand: string | null) => {
    setFolderFiles(files);
    setSkippedFiles(skipped);
    setForm((prev) => {
      const nextTitle = prev.title || folderName || "";
      const slug = slugifyFolderName(folderName || nextTitle || "code-folder");
      const defaultPath = slug ? `day-${String(day.dayNumber).padStart(2, "0")}/${slug}` : "";
      return {
        ...prev,
        title: nextTitle,
        runCommand: prev.runCommand || suggestedRunCommand || "",
        githubPath: prev.githubPath || defaultPath,
      };
    });
  };

  const scanFolder = async (runner: () => Promise<Awaited<ReturnType<typeof scanFileListFolder>>>, emptyMsg: string) => {
    setScanningFolder(true);
    setFormError(null);
    try {
      const scanned = await runner();
      applyScanned(scanned.folderName, scanned.files, scanned.skipped, scanned.suggestedRunCommand);
      if (scanned.files.length === 0) setFormError(emptyMsg);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to read folder");
    } finally {
      setScanningFolder(false);
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  };

  const handleFolderDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    void scanFolder(() => scanDroppedFolder(e.dataTransfer), "No readable text/code files found in the dropped folder.");
  };

  const handleFileUpload = async (file: File) => {
    setUploading(true);
    setFormError(null);
    try {
      const uploaded = await api.uploadFile(file);
      setForm((prev) => ({
        ...prev,
        url: uploaded.url,
        title: prev.title || uploaded.filename,
        filename: prev.type === "CODE" && !prev.filename ? uploaded.filename : prev.filename,
      }));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const isPasteCode = form.type === "CODE" && form.codeInputMode === "paste";
    const isFolderCode = form.type === "CODE" && form.codeInputMode === "folder";
    const selectedFiles = folderFiles.filter((f) => f.selected).map((f) => ({ path: f.path, content: f.content, language: f.language ?? null }));

    if (isFolderCode && selectedFiles.length === 0) return setFormError("Please select a code folder with at least one checked file.");
    if (isPasteCode && !form.content.trim()) return setFormError("Please paste code content before saving.");

    setSaving(true);
    try {
      const payloadUrl = isPasteCode || isFolderCode ? null : form.url;
      const payloadContent = form.type === "CODE" ? (isPasteCode ? form.content : null) : undefined;
      const payloadLanguage = form.type === "CODE" && !isFolderCode ? form.language || null : null;
      const payloadFilename = form.type === "CODE" && !isFolderCode ? form.filename || null : null;
      const common = {
        title: form.title,
        description: form.description || null,
        type: form.type,
        url: payloadUrl,
        language: payloadLanguage,
        filename: payloadFilename,
        runCommand: isFolderCode ? form.runCommand || null : null,
        githubRepoUrl: isFolderCode ? form.githubRepoUrl || null : null,
        githubBranch: isFolderCode ? form.githubBranch || null : null,
        githubPath: isFolderCode ? form.githubPath || null : null,
        publishedAt: form.publishedAt,
      };

      const saved = editingResource
        ? await api.updateResource(editingResource.id, {
            ...common,
            ...(payloadContent !== undefined ? { content: payloadContent } : {}),
            ...(isFolderCode ? { files: selectedFiles } : editingResource.fileCount ? { files: [] } : {}),
          })
        : await api.createResource(day.id, {
            ...common,
            content: payloadContent ?? null,
            ...(isFolderCode ? { files: selectedFiles } : {}),
            order: day.resources.length > 0 ? Math.max(...day.resources.map((r) => r.order)) + 1 : 1,
          });

      if (isFolderCode && form.pushToGithubOnSave && form.githubRepoUrl.trim()) {
        try {
          await api.pushResourceToGithub(saved.id, {
            repoUrl: form.githubRepoUrl.trim(),
            branch: form.githubBranch.trim() || undefined,
            targetPath: form.githubPath.trim(),
            commitMessage: `Day ${day.dayNumber}: ${form.title}`,
          });
        } catch (pushErr) {
          await onSaved();
          onResourceCreated?.(saved);
          setFormError(`Folder saved, but GitHub push failed: ${pushErr instanceof Error ? pushErr.message : "Unknown error"}`);
          return;
        }
      }

      onClose();
      await onSaved();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save resource");
    } finally {
      setSaving(false);
    }
  };

  const pasteLanguage = inferCodeLanguage(form.filename || null, form.language || null) ?? "javascript";

  return (
    <AdminModal
      open={open}
      title={editingResource ? "Edit Resource" : "Add Resource"}
      subtitle={`Day ${day.dayNumber}: ${day.title}`}
      maxWidthClass={form.type === "CODE" && form.codeInputMode !== "link" ? "max-w-2xl" : "max-w-lg"}
      onClose={onClose}
    >
      <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {formError && <AdminAlert tone="error" onDismiss={() => setFormError(null)}>{formError}</AdminAlert>}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className={adminLabelClass}>Resource Type</label>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as ResourceType })} className={adminSelectClass}>
                {RESOURCE_TYPES.map((t) => <option key={t} value={t}>{RESOURCE_TYPE_LABELS[t]}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className={adminLabelClass}>Title</label>
              <input type="text" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g., Lecture 3 Slides" className={adminInputClass} />
            </div>
          </div>

          {form.type === "CODE" && (
            <>
              <div>
                <label className={adminLabelClass}>Code Source</label>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                  {CODE_MODES.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setForm({ ...form, codeInputMode: id })}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                        form.codeInputMode === id ? "bg-emerald-800 text-emerald-50" : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {form.codeInputMode !== "folder" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className={adminLabelClass}>Language (optional)</label>
                    <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} className={adminSelectClass}>
                      <option value="">Auto-detect</option>
                      {CODE_LANGUAGES.map((lang) => <option key={lang} value={lang}>{CODE_LANGUAGE_LABELS[lang]}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className={adminLabelClass}>Filename (optional)</label>
                    <input type="text" value={form.filename} onChange={(e) => setForm({ ...form, filename: e.target.value })} placeholder="e.g., server.ts" className={`${adminInputClass} font-mono`} />
                  </div>
                </div>
              )}
            </>
          )}

          {form.type === "CODE" && form.codeInputMode === "folder" ? (
            <div className="space-y-4">
              <div
                onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleFolderDrop}
                className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
                  dragActive ? "border-emerald-500 bg-emerald-950/30" : "border-zinc-700 bg-zinc-950/60 hover:border-zinc-600"
                }`}
              >
                <FolderUp className="mx-auto h-7 w-7 text-emerald-400" />
                <p className="mt-2 text-sm font-medium text-zinc-200">
                  {scanningFolder ? "Scanning folder..." : "Drop a code folder here or choose one from your computer"}
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Automatically skips <code>node_modules</code>, <code>.git</code>, <code>dist</code>, <code>.env</code>, and binary files.
                </p>
                <div className="mt-3">
                  <AdminButton variant="secondary" size="sm" loading={scanningFolder} onClick={() => folderInputRef.current?.click()}>
                    <FolderCode className="h-3.5 w-3.5 text-emerald-400" />
                    {folderFiles.length > 0 ? "Replace Folder" : "Choose Folder"}
                  </AdminButton>
                  <input
                    ref={folderInputRef}
                    type="file"
                    className="hidden"
                    multiple
                    // @ts-expect-error webkitdirectory is supported across modern browsers
                    webkitdirectory=""
                    directory=""
                    onChange={(e) => {
                      const files = e.target.files;
                      if (files && files.length > 0) {
                        void scanFolder(() => scanFileListFolder(files), "No readable text/code files found in that folder.");
                      }
                    }}
                  />
                </div>
              </div>

              {loadingExistingFiles ? (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-center text-xs text-zinc-400">Loading existing folder files...</div>
              ) : folderFiles.length > 0 ? (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950">
                  <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-xs">
                    <span className="font-medium text-zinc-200">
                      {folderFiles.filter((f) => f.selected).length} / {folderFiles.length} files selected (
                      {formatBytes(folderFiles.filter((f) => f.selected).reduce((s, f) => s + f.sizeBytes, 0))})
                    </span>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => setFolderFiles((p) => p.map((f) => ({ ...f, selected: true })))} className="text-emerald-400 hover:underline">All</button>
                      <button type="button" onClick={() => setFolderFiles((p) => p.map((f) => ({ ...f, selected: false })))} className="text-zinc-400 hover:underline">None</button>
                    </div>
                  </div>
                  <div className="max-h-44 divide-y divide-zinc-900 overflow-y-auto px-2 py-1">
                    {folderFiles.map((file, idx) => (
                      <label key={file.path} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-zinc-900">
                        <input
                          type="checkbox"
                          checked={file.selected}
                          onChange={(e) => setFolderFiles((p) => p.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item)))}
                          className="rounded border-zinc-600 bg-zinc-900 text-emerald-600"
                        />
                        <span className="min-w-0 flex-1 truncate font-mono text-zinc-200">{file.path}</span>
                        <span className="shrink-0 text-[11px] text-zinc-500">{formatBytes(file.sizeBytes)}</span>
                      </label>
                    ))}
                  </div>
                  {skippedFiles.length > 0 && (
                    <details className="border-t border-zinc-800 px-3 py-2 text-[11px] text-zinc-500">
                      <summary className="cursor-pointer hover:text-zinc-300">
                        {skippedFiles.length} ignored {skippedFiles.length === 1 ? "file" : "files"}
                      </summary>
                      <ul className="mt-1.5 max-h-24 space-y-0.5 overflow-y-auto font-mono">
                        {skippedFiles.slice(0, 50).map((s) => <li key={`${s.path}-${s.reason}`} className="truncate">{s.path} — {s.reason}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
              ) : null}

              <div>
                <label className={adminLabelClass}>
                  <span className="inline-flex items-center gap-1.5">
                    <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                    In-Browser Run Command (optional)
                  </span>
                </label>
                <input type="text" value={form.runCommand} onChange={(e) => setForm({ ...form, runCommand: e.target.value })} placeholder='e.g., npm run dev, node index.js, or "static" for HTML/CSS' className={`${adminInputClass} font-mono text-xs`} />
              </div>

              <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                    <GitBranch className="h-3.5 w-3.5 text-emerald-400" />
                    GitHub Integration (optional)
                  </span>
                  {githubStatus && (
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${githubStatus.configured ? "bg-emerald-950/70 text-emerald-300" : "bg-amber-950/60 text-amber-300"}`}>
                      {githubStatus.configured ? "Token configured" : "Set GITHUB_TOKEN in .env"}
                    </span>
                  )}
                </div>
                <div>
                  <label className={adminLabelClass}>Public GitHub Repository URL</label>
                  <input type="text" value={form.githubRepoUrl} onChange={(e) => setForm({ ...form, githubRepoUrl: e.target.value })} placeholder="https://github.com/owner/repo" className={`${adminInputClass} font-mono text-xs`} />
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className={adminLabelClass}>Branch</label>
                    <input type="text" value={form.githubBranch} onChange={(e) => setForm({ ...form, githubBranch: e.target.value })} placeholder="main" className={`${adminInputClass} font-mono text-xs`} />
                  </div>
                  <div>
                    <label className={adminLabelClass}>Folder Path in Repo</label>
                    <input type="text" value={form.githubPath} onChange={(e) => setForm({ ...form, githubPath: e.target.value })} placeholder={`day-${String(day.dayNumber).padStart(2, "0")}/my-demo`} className={`${adminInputClass} font-mono text-xs`} />
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                  <input type="checkbox" checked={form.pushToGithubOnSave} disabled={!form.githubRepoUrl.trim()} onChange={(e) => setForm({ ...form, pushToGithubOnSave: e.target.checked })} className="rounded border-zinc-600 bg-zinc-900 text-emerald-600 disabled:opacity-40" />
                  Push this folder to GitHub immediately on save
                </label>
              </div>
            </div>
          ) : form.type === "CODE" && form.codeInputMode === "paste" ? (
            <div>
              <label className={adminLabelClass}>Code</label>
              <div className="overflow-hidden rounded-xl border border-zinc-700/90">
                <CodeMirrorEditor value={form.content} onChange={(next) => setForm({ ...form, content: next })} language={pasteLanguage} className="h-60" />
              </div>
            </div>
          ) : (
            <div>
              <label className={adminLabelClass}>URL or Uploaded File</label>
              <div className="flex gap-2">
                <input type="text" required value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://... or upload a file" className={`${adminInputClass} flex-1`} />
                <label className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 transition hover:border-zinc-600 hover:bg-zinc-800">
                  <Upload className="h-3.5 w-3.5 text-emerald-400" />
                  {uploading ? "Uploading..." : "Upload"}
                  <input type="file" className="hidden" disabled={uploading} onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFileUpload(f); }} />
                </label>
              </div>
            </div>
          )}

          <div>
            <label className={adminLabelClass}>Description (optional)</label>
            <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Short note about this material..." className={adminTextareaClass} />
          </div>

          <PublishControl value={form.publishedAt} onChange={(nextIso) => setForm({ ...form, publishedAt: nextIso })} />
        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t border-zinc-800 px-6 py-3.5">
          <AdminButton variant="secondary" size="sm" onClick={onClose}>Cancel</AdminButton>
          <AdminButton type="submit" variant="primary" size="sm" loading={saving} disabled={uploading || scanningFolder}>
            {saving ? (form.pushToGithubOnSave ? "Saving & Pushing..." : "Saving...") : editingResource ? "Save Changes" : "Add Resource"}
          </AdminButton>
        </div>
      </form>
    </AdminModal>
  );
}
