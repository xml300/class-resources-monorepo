import { inferCodeLanguage } from "@repo/shared";
import {
  buildGithubFolderUrl,
  extractSubtreeBlobs,
  shouldIgnoreGithubFilePath,
  suggestRunCommandFromFiles,
  type GitTreeBlobEntry,
} from "../lib/githubUrl.js";
import {
  getOptionalGithubToken,
  GithubApiError,
  githubRequest,
  parseRepoAndTarget,
  runWithConcurrency,
} from "./githubClient.js";

const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 500;

export interface PulledGithubFile {
  path: string;
  content: string;
  language: string | null;
  sizeBytes: number;
}

export interface PullFilesFromGithubOptions {
  repoUrl: string;
  branch?: string;
  targetPath?: string;
}

export interface PullFilesFromGithubResult {
  repoUrl: string;
  owner: string;
  repo: string;
  branch: string;
  targetPath: string;
  folderUrl: string;
  commitSha: string;
  commitUrl: string;
  files: PulledGithubFile[];
  skipped: Array<{ path: string; reason: string }>;
  suggestedRunCommand: string | null;
  pulledAt: string;
}

export async function pullFilesFromGithub(
  options: PullFilesFromGithubOptions
): Promise<PullFilesFromGithubResult> {
  const token = getOptionalGithubToken();
  const { owner, repo, canonicalRepoUrl, branch: urlBranch, targetPath } = parseRepoAndTarget(
    options.repoUrl,
    options.targetPath
  );

  const repoResp = await githubRequest<{ default_branch: string }>(`/repos/${owner}/${repo}`, token, {
    permissionHint: "Ensure GITHUB_TOKEN has Contents: Read access to this repository.",
  });
  const branch = options.branch?.trim() || urlBranch || repoResp.data.default_branch || "main";

  const refResp = await githubRequest<{ object: { sha: string } }>(
    `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
    token
  );
  const commitSha = refResp.data.object.sha;
  const commitResp = await githubRequest<{ tree: { sha: string } }>(
    `/repos/${owner}/${repo}/git/commits/${commitSha}`,
    token
  );
  const treeResp = await githubRequest<{
    tree: Array<{ path: string; mode: string; type: string; sha: string; size?: number }>;
  }>(`/repos/${owner}/${repo}/git/trees/${commitResp.data.tree.sha}?recursive=1`, token);

  const allBlobs: Array<GitTreeBlobEntry & { size?: number }> = treeResp.data.tree
    .filter((e) => e.type === "blob" && Boolean(e.sha))
    .map((e) => ({ path: e.path, mode: e.mode, type: "blob" as const, sha: e.sha, size: e.size }));

  const candidates = extractSubtreeBlobs(allBlobs, targetPath).sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath)
  );
  if (candidates.length === 0) {
    throw new GithubApiError(
      targetPath
        ? `No files found under "${targetPath}" on branch "${branch}" in ${owner}/${repo}.`
        : `No files found on branch "${branch}" in ${owner}/${repo}.`,
      404
    );
  }

  const skipped: Array<{ path: string; reason: string }> = [];
  const toFetch: typeof candidates = [];
  let projectedBytes = 0;

  for (const item of candidates) {
    const ignoreReason = shouldIgnoreGithubFilePath(item.relativePath);
    if (ignoreReason) {
      skipped.push({ path: item.relativePath, reason: ignoreReason });
      continue;
    }
    const size = item.size ?? 0;
    if (size > MAX_SINGLE_FILE_BYTES) {
      skipped.push({ path: item.relativePath, reason: `File too large (${Math.round(size / 1024)} KB > 512 KB)` });
      continue;
    }
    if (toFetch.length >= MAX_FILES) {
      skipped.push({ path: item.relativePath, reason: `Exceeded ${MAX_FILES} file limit` });
      continue;
    }
    if (projectedBytes + size > MAX_TOTAL_BYTES) {
      skipped.push({ path: item.relativePath, reason: "Exceeded 10 MB total folder limit" });
      continue;
    }
    projectedBytes += size;
    toFetch.push(item);
  }

  if (toFetch.length === 0) {
    throw new GithubApiError(
      "No readable text/code files found at that GitHub path (binaries, node_modules, lockfiles, and .env files are skipped).",
      400
    );
  }

  const fetched = await runWithConcurrency(toFetch, 6, async (candidate) => {
    const blobResp = await githubRequest<{ content: string; encoding: string }>(
      `/repos/${owner}/${repo}/git/blobs/${candidate.sha}`,
      token
    );
    const decoded =
      blobResp.data.encoding === "base64"
        ? Buffer.from(blobResp.data.content.replace(/\n/g, ""), "base64").toString("utf-8")
        : blobResp.data.content ?? "";

    if (decoded.slice(0, 4096).includes("\u0000")) {
      return { skippedReason: "Binary content detected", candidate };
    }
    return {
      file: {
        path: candidate.relativePath,
        content: decoded,
        language: inferCodeLanguage(candidate.relativePath, null),
        sizeBytes: Buffer.byteLength(decoded, "utf-8"),
      } satisfies PulledGithubFile,
    };
  });

  const files: PulledGithubFile[] = [];
  for (const item of fetched) {
    if ("file" in item && item.file) files.push(item.file);
    else if ("skippedReason" in item && item.candidate) {
      skipped.push({ path: item.candidate.relativePath, reason: item.skippedReason });
    }
  }
  if (files.length === 0) {
    throw new GithubApiError("All files at that GitHub path were binary or excluded.", 400);
  }
  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    repoUrl: canonicalRepoUrl, owner, repo, branch, targetPath,
    folderUrl: buildGithubFolderUrl(owner, repo, branch, targetPath),
    commitSha,
    commitUrl: `${canonicalRepoUrl}/commit/${commitSha}`,
    files,
    skipped,
    suggestedRunCommand: suggestRunCommandFromFiles(files),
    pulledAt: new Date().toISOString(),
  };
}
