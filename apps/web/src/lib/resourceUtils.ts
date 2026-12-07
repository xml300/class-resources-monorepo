import type { ProjectDifficulty, ResourceDTO } from "@repo/shared";

export const DIFFICULTY_STYLES: Record<ProjectDifficulty, string> = {
  BEGINNER: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  INTERMEDIATE: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  ADVANCED: "border-rose-500/30 bg-rose-500/10 text-rose-300",
};

export function isMarkdownUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const clean = url.split(/[?#]/)[0].toLowerCase();
  return clean.endsWith(".md") || clean.endsWith(".markdown");
}

export function isRawCodeDescription(desc: string | null | undefined): boolean {
  if (!desc) return false;
  const t = desc.trim();
  return (
    t.startsWith("```") ||
    /^(import|export|const|let|var|function|class|interface|type|def|from|SELECT|CREATE|FROM|<!DOCTYPE|<html)\b/m.test(t) ||
    (t.includes("\n") && /[;{}()=>]/.test(t))
  );
}

export function getResourceRoute(resource: Pick<ResourceDTO, "id" | "type">): string {
  if (resource.type === "CODE") return `/code/${resource.id}`;
  if (resource.type === "ASSIGNMENT") return `/exercises/${resource.id}`;
  return `/resources/${resource.id}`;
}

export function buildGithubFolderUrl(
  repoUrl: string | null | undefined,
  branch?: string | null,
  subpath?: string | null
): string | null {
  if (!repoUrl) return null;
  const base = repoUrl.replace(/\/+$/, "");
  const br = encodeURIComponent(branch || "main");
  const cleanPath = (subpath || "").replace(/^\/+|\/+$/g, "");
  if (!cleanPath) return `${base}/tree/${br}`;
  return `${base}/tree/${br}/${cleanPath.split("/").map(encodeURIComponent).join("/")}`;
}

export function isGithubRepoUrl(url: string | null | undefined): boolean {
  if (!url?.trim()) return false;
  try {
    const parsed = new URL(url.trim().startsWith("github.com/") ? `https://${url.trim()}` : url.trim());
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return false;
    const segments = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    return segments.length >= 2;
  } catch {
    return false;
  }
}
