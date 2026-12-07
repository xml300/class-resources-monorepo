import { env } from "../env.js";
import { normalizeRepoTargetPath, parseGithubRepoUrl } from "../lib/githubUrl.js";

export class GithubApiError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "GithubApiError";
    this.status = status;
  }
}

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_FETCH_TIMEOUT_MS = 30_000;

export function getOptionalGithubToken(): string | null {
  const token = env.GITHUB_TOKEN.trim();
  return token.length > 0 ? token : null;
}

export function requireGithubToken(actionDescription: string): string {
  const token = getOptionalGithubToken();
  if (!token) {
    throw new GithubApiError(
      `GITHUB_TOKEN is not configured on the server. Add a GitHub Personal Access Token to apps/api/.env to ${actionDescription}.`,
      400
    );
  }
  return token;
}

export function parseRepoAndTarget(repoUrl: string, rawTargetPath?: string) {
  try {
    const parsed = parseGithubRepoUrl(repoUrl);
    const targetPath = normalizeRepoTargetPath(
      rawTargetPath !== undefined && rawTargetPath !== "" ? rawTargetPath : parsed.subpath ?? ""
    );
    return { ...parsed, targetPath };
  } catch (err) {
    throw new GithubApiError(
      err instanceof Error ? err.message : "Invalid GitHub repository settings",
      400
    );
  }
}

export async function githubRequest<T>(
  endpoint: string,
  token: string | null,
  init?: RequestInit & { permissionHint?: string }
): Promise<{ status: number; data: T }> {
  const { permissionHint, ...fetchInit } = init ?? {};
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "class-resources-monorepo",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(fetchInit.body ? { "Content-Type": "application/json" } : {}),
    ...(fetchInit.headers as Record<string, string> | undefined),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${GITHUB_API_BASE}${endpoint}`, {
      ...fetchInit,
      headers,
      signal: fetchInit.signal ?? controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (!res.ok) {
    const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
    const msg = typeof obj?.message === "string" ? obj.message : `GitHub API error (${res.status})`;
    const errorsDetail = Array.isArray(obj?.errors)
      ? (obj.errors as Array<{ message?: string }>).map((e) => e?.message).filter(Boolean).join("; ")
      : "";
    const fullMsg = errorsDetail ? `${msg}: ${errorsDetail}` : msg;

    if (res.status === 401) {
      throw new GithubApiError(`GitHub authentication failed (${fullMsg}). Check GITHUB_TOKEN in apps/api/.env.`, 401);
    }
    if (res.status === 403) {
      const hint =
        permissionHint ||
        (token
          ? "Ensure GITHUB_TOKEN has the required repository permissions."
          : "Configure GITHUB_TOKEN in apps/api/.env for private repos or higher rate limits.");
      throw new GithubApiError(`GitHub permission denied (${fullMsg}). ${hint}`, 403);
    }
    if (res.status === 404) {
      throw new GithubApiError(
        `GitHub resource not found (${fullMsg}). Verify the repository URL, branch, PR number, and token access.`,
        404
      );
    }
    throw new GithubApiError(`GitHub API error: ${fullMsg}`, res.status);
  }

  return { status: res.status, data: parsed as T };
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}
