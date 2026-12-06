import type { MiniProjectDTO } from "@repo/shared";
import type {
  TemplateId,
  WorkspaceFile,
  WorkspaceProject,
} from "../components/ProjectWorkspace";

export interface EditorProjectRecord {
  id: string;
  title: string;
  summary: string | null;
  instructions: string | null;
  template: TemplateId;
  sourceMiniProjectId?: string;
  createdAt: string;
  updatedAt: string;
}

const CATALOG_KEY = "dedicated-editor-projects:v1";

function workspaceKey(projectId: string): string {
  return `mini-project-workspace:${projectId}`;
}

function createId(prefix = "proj"): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

function writeCatalog(projects: EditorProjectRecord[]): void {
  try {
    localStorage.setItem(CATALOG_KEY, JSON.stringify(projects));
  } catch {
    // ignore storage quota errors
  }
}

export function listEditorProjects(): EditorProjectRecord[] {
  try {
    const raw = localStorage.getItem(CATALOG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter(
          (p): p is EditorProjectRecord =>
            typeof p?.id === "string" && typeof p?.title === "string"
        );
      }
    }
  } catch {
    // ignore corrupted storage
  }

  const now = new Date().toISOString();
  const starter: EditorProjectRecord = {
    id: "sandbox-starter",
    title: "Sandbox Project",
    summary: "Standalone Node.js playground project",
    instructions:
      "## Sandbox Project\n\nUse this full-screen editor to create files, install npm packages, run Node.js or Express servers, or preview HTML/CSS/JS apps.",
    template: "node",
    createdAt: now,
    updatedAt: now,
  };
  writeCatalog([starter]);
  return [starter];
}

export function createEditorProject(input: {
  title: string;
  template: TemplateId;
  summary?: string | null;
  instructions?: string | null;
  files?: WorkspaceFile[];
  sourceMiniProjectId?: string;
  customId?: string;
}): EditorProjectRecord {
  const existing = listEditorProjects();
  const id = input.customId ?? createId("proj");
  const now = new Date().toISOString();

  // If customId already exists in catalog, just update timestamp & return it
  const found = existing.find((p) => p.id === id);
  if (found) {
    return found;
  }

  const record: EditorProjectRecord = {
    id,
    title: input.title.trim() || "Untitled Project",
    summary: input.summary ?? null,
    instructions: input.instructions ?? null,
    template: input.template,
    sourceMiniProjectId: input.sourceMiniProjectId,
    createdAt: now,
    updatedAt: now,
  };

  if (input.files && input.files.length > 0) {
    const primary =
      input.files.find((f) => f.path !== "package.json")?.path ??
      input.files[0].path;
    try {
      localStorage.setItem(
        workspaceKey(id),
        JSON.stringify({
          template: input.template,
          files: input.files,
          folders: [],
          openTabs: [primary],
          activeFile: primary,
        })
      );
    } catch {
      // ignore storage errors
    }
  }

  writeCatalog([record, ...existing]);
  return record;
}

export function importMiniProjectToEditor(
  miniProject: MiniProjectDTO
): EditorProjectRecord {
  const haystack = `${miniProject.title} ${miniProject.summary ?? ""} ${miniProject.tags.join(" ")}`.toLowerCase();
  const template: TemplateId =
    haystack.includes("express") ||
    haystack.includes("api") ||
    haystack.includes("server")
      ? "express"
      : haystack.includes("html") ||
          haystack.includes("css") ||
          haystack.includes("frontend")
        ? "web"
        : "node";

  // Reuse miniProject.id so edits stay synced with /projects/:id
  return createEditorProject({
    customId: miniProject.id,
    title: miniProject.title,
    summary: miniProject.summary,
    instructions: miniProject.instructions,
    template,
    sourceMiniProjectId: miniProject.id,
  });
}

export function renameEditorProject(
  id: string,
  newTitle: string
): EditorProjectRecord[] {
  const trimmed = newTitle.trim();
  const list = listEditorProjects();
  if (!trimmed) return list;
  const now = new Date().toISOString();
  const updated = list.map((p) =>
    p.id === id ? { ...p, title: trimmed, updatedAt: now } : p
  );
  writeCatalog(updated);
  return updated;
}

export function duplicateEditorProject(
  id: string
): { projects: EditorProjectRecord[]; created: EditorProjectRecord | null } {
  const list = listEditorProjects();
  const source = list.find((p) => p.id === id);
  if (!source) return { projects: list, created: null };

  const newId = createId("proj");
  const now = new Date().toISOString();
  const copy: EditorProjectRecord = {
    ...source,
    id: newId,
    title: `${source.title} (Copy)`,
    sourceMiniProjectId: undefined,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const rawWs = localStorage.getItem(workspaceKey(source.id));
    if (rawWs) {
      localStorage.setItem(workspaceKey(newId), rawWs);
    }
  } catch {
    // ignore
  }

  const next = [copy, ...list];
  writeCatalog(next);
  return { projects: next, created: copy };
}

export function deleteEditorProject(id: string): EditorProjectRecord[] {
  const list = listEditorProjects().filter((p) => p.id !== id);
  try {
    localStorage.removeItem(workspaceKey(id));
  } catch {
    // ignore
  }
  if (list.length === 0) {
    localStorage.removeItem(CATALOG_KEY);
    return listEditorProjects();
  }
  writeCatalog(list);
  return list;
}

export function toWorkspaceProject(
  record: EditorProjectRecord
): WorkspaceProject {
  return {
    id: record.id,
    title: record.title,
    summary: record.summary,
    instructions: record.instructions,
    initialTemplate: record.template,
  };
}
