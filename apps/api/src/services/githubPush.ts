import type { PushToGithubResultDTO } from "@repo/shared";
import {
  buildGithubFolderUrl,
  filterPreservedTreeBlobs,
  joinRepoFilePath,
  type GitTreeBlobEntry,
} from "../lib/githubUrl.js";
import {
  GithubApiError,
  githubRequest,
  parseRepoAndTarget,
  requireGithubToken,
  runWithConcurrency,
} from "./githubClient.js";

interface PushFilesToGithubOptions {
  repoUrl: string;
  branch?: string;
  targetPath?: string;
  commitMessage?: string;
  files: Array<{ path: string; content: string }>;
}

const WRITE_HINT = "Ensure GITHUB_TOKEN has Contents: Read & Write access to this repository.";

export async function pushFilesToGithub(
  options: PushFilesToGithubOptions
): Promise<PushToGithubResultDTO> {
  const token = requireGithubToken("push code folders (with Contents: Read & Write)");
  if (!options.files?.length) {
    throw new GithubApiError("No files to push to GitHub.", 400);
  }

  const { owner, repo, canonicalRepoUrl, branch: urlBranch, targetPath } = parseRepoAndTarget(
    options.repoUrl,
    options.targetPath
  );

  const repoResp = await githubRequest<{ default_branch: string }>(
    `/repos/${owner}/${repo}`,
    token,
    { permissionHint: WRITE_HINT }
  );
  const branch = options.branch?.trim() || urlBranch || repoResp.data.default_branch || "main";
  const commitMessage =
    options.commitMessage?.trim() ||
    (targetPath ? `Update code folder: ${targetPath}` : "Update code folder from Class Resources");

  let headCommitSha: string | null = null;
  let baseTreeSha: string | null = null;

  try {
    const refResp = await githubRequest<{ object: { sha: string } }>(
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
      token
    );
    headCommitSha = refResp.data.object.sha;
    const commitResp = await githubRequest<{ tree: { sha: string } }>(
      `/repos/${owner}/${repo}/git/commits/${headCommitSha}`,
      token
    );
    baseTreeSha = commitResp.data.tree.sha;
  } catch (err) {
    if (!(err instanceof GithubApiError) || (err.status !== 409 && err.status !== 404)) {
      throw err;
    }
    // Bootstrap brand-new empty repo via Contents API
    const firstFile = options.files[0];
    const firstRepoPath = joinRepoFilePath(targetPath, firstFile.path);
    const bootstrapResp = await githubRequest<{ commit: { sha: string; tree: { sha: string } } }>(
      `/repos/${owner}/${repo}/contents/${firstRepoPath.split("/").map(encodeURIComponent).join("/")}`,
      token,
      {
        method: "PUT",
        permissionHint: WRITE_HINT,
        body: JSON.stringify({
          message: options.files.length === 1 ? commitMessage : `Initialize repository with ${firstRepoPath}`,
          content: Buffer.from(firstFile.content, "utf-8").toString("base64"),
          branch,
        }),
      }
    );

    if (options.files.length === 1) {
      const sha = bootstrapResp.data.commit.sha;
      return {
        repoUrl: canonicalRepoUrl, owner, repo, branch, targetPath,
        folderUrl: buildGithubFolderUrl(owner, repo, branch, targetPath),
        commitSha: sha,
        commitUrl: `${canonicalRepoUrl}/commit/${sha}`,
        filesPushed: 1,
        pushedAt: new Date().toISOString(),
      };
    }

    headCommitSha = bootstrapResp.data.commit.sha;
    baseTreeSha = bootstrapResp.data.commit.tree.sha;
  }

  const existingTreeResp = await githubRequest<{
    truncated: boolean;
    tree: Array<{ path: string; mode: string; type: string; sha: string }>;
  }>(`/repos/${owner}/${repo}/git/trees/${baseTreeSha}?recursive=1`, token);

  const existingBlobs: GitTreeBlobEntry[] = existingTreeResp.data.tree
    .filter((e): e is GitTreeBlobEntry => e.type === "blob" && Boolean(e.sha))
    .map((e) => ({ path: e.path, mode: e.mode, type: "blob", sha: e.sha }));

  const newBlobEntries = await runWithConcurrency(options.files, 5, async (file) => {
    const blobResp = await githubRequest<{ sha: string }>(`/repos/${owner}/${repo}/git/blobs`, token, {
      method: "POST",
      permissionHint: WRITE_HINT,
      body: JSON.stringify({ content: file.content, encoding: "utf-8" }),
    });
    return {
      path: joinRepoFilePath(targetPath, file.path),
      mode: "100644",
      type: "blob" as const,
      sha: blobResp.data.sha,
    };
  });

  const treePayload = !existingTreeResp.data.truncated
    ? { tree: [...filterPreservedTreeBlobs(existingBlobs, targetPath), ...newBlobEntries] }
    : { base_tree: baseTreeSha, tree: newBlobEntries };

  const newTreeResp = await githubRequest<{ sha: string }>(`/repos/${owner}/${repo}/git/trees`, token, {
    method: "POST",
    permissionHint: WRITE_HINT,
    body: JSON.stringify(treePayload),
  });

  const newCommitResp = await githubRequest<{ sha: string }>(`/repos/${owner}/${repo}/git/commits`, token, {
    method: "POST",
    permissionHint: WRITE_HINT,
    body: JSON.stringify({
      message: commitMessage,
      tree: newTreeResp.data.sha,
      parents: headCommitSha ? [headCommitSha] : [],
    }),
  });

  await githubRequest(`/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, token, {
    method: "PATCH",
    permissionHint: WRITE_HINT,
    body: JSON.stringify({ sha: newCommitResp.data.sha, force: false }),
  });

  return {
    repoUrl: canonicalRepoUrl, owner, repo, branch, targetPath,
    folderUrl: buildGithubFolderUrl(owner, repo, branch, targetPath),
    commitSha: newCommitResp.data.sha,
    commitUrl: `${canonicalRepoUrl}/commit/${newCommitResp.data.sha}`,
    filesPushed: options.files.length,
    pushedAt: new Date().toISOString(),
  };
}
