import type {
  GithubPullRequestCommentDTO,
  GithubPullRequestDetailDTO,
  GithubPullRequestReviewDTO,
  GithubPullRequestSummaryDTO,
  GithubUserDTO,
  MergePrResultDTO,
  PrMergeMethod,
  PrReviewEvent,
} from "@repo/shared";
import {
  getOptionalGithubToken,
  GithubApiError,
  githubRequest,
  parseRepoAndTarget,
  requireGithubToken,
} from "./githubClient.js";

interface RawUser { login: string; avatar_url: string; html_url: string }
interface RawPr {
  number: number; title: string; body: string | null; state: "open" | "closed";
  draft?: boolean; merged?: boolean; merged_at: string | null; html_url: string;
  user: RawUser | null; head: { ref: string; sha: string }; base: { ref: string };
  created_at: string; updated_at: string; comments?: number; review_comments?: number;
  additions?: number; deletions?: number; changed_files?: number; commits?: number;
  mergeable?: boolean | null; mergeable_state?: string | null;
  labels?: Array<{ name?: string; color?: string }>;
}
interface RawFile {
  filename: string; status: string; additions: number; deletions: number;
  changes: number; patch?: string; previous_filename?: string;
}
interface RawComment {
  id: number; body: string | null; user: RawUser | null;
  created_at: string; updated_at: string; html_url: string;
  path?: string; line?: number | null; original_line?: number | null;
}
interface RawReview {
  id: number; state: string; body: string | null; user: RawUser | null;
  submitted_at: string | null; html_url: string;
}
interface RawCommit {
  sha: string; html_url: string;
  commit: { message: string; author?: { name?: string; date?: string } | null };
  author?: { login?: string } | null;
}

const mapUser = (u: RawUser | null | undefined): GithubUserDTO | null =>
  u ? { login: u.login, avatarUrl: u.avatar_url, htmlUrl: u.html_url } : null;

const mapComment = (c: RawComment, isReviewComment: boolean): GithubPullRequestCommentDTO => ({
  id: c.id,
  body: c.body ?? "",
  user: mapUser(c.user),
  createdAt: c.created_at,
  updatedAt: c.updated_at,
  htmlUrl: c.html_url,
  path: isReviewComment ? (c.path ?? null) : null,
  line: isReviewComment ? (c.line ?? c.original_line ?? null) : null,
  isReviewComment,
});

const mapReview = (r: RawReview): GithubPullRequestReviewDTO => ({
  id: r.id,
  state: r.state,
  body: r.body ?? "",
  user: mapUser(r.user),
  submittedAt: r.submitted_at ?? null,
  htmlUrl: r.html_url,
});

const mapPrSummary = (raw: RawPr): GithubPullRequestSummaryDTO => ({
  number: raw.number,
  title: raw.title,
  state: raw.state,
  draft: Boolean(raw.draft),
  merged: Boolean(raw.merged || raw.merged_at),
  htmlUrl: raw.html_url,
  user: mapUser(raw.user),
  headRef: raw.head?.ref ?? "",
  headSha: raw.head?.sha ?? "",
  baseRef: raw.base?.ref ?? "",
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  mergedAt: raw.merged_at ?? null,
  comments: raw.comments ?? 0,
  reviewComments: raw.review_comments ?? 0,
  labels: (raw.labels ?? [])
    .filter((l) => Boolean(l.name))
    .map((l) => ({ name: l.name!, color: l.color || "3f3f46" })),
});

export async function listPullRequests(options: {
  repoUrl: string;
  state?: "open" | "closed" | "all";
}): Promise<GithubPullRequestSummaryDTO[]> {
  const { owner, repo } = parseRepoAndTarget(options.repoUrl);
  const resp = await githubRequest<RawPr[]>(
    `/repos/${owner}/${repo}/pulls?state=${encodeURIComponent(options.state ?? "open")}&sort=updated&direction=desc&per_page=50`,
    getOptionalGithubToken(),
    { permissionHint: "Ensure GITHUB_TOKEN has Pull requests: Read access to this repository." }
  );
  return resp.data.map(mapPrSummary);
}

export async function getPullRequestDetail(options: {
  repoUrl: string;
  pullNumber: number;
}): Promise<GithubPullRequestDetailDTO> {
  const { owner, repo } = parseRepoAndTarget(options.repoUrl);
  const token = getOptionalGithubToken();
  const base = `/repos/${owner}/${repo}`;
  const n = options.pullNumber;

  const [prResp, filesResp, issueCommentsResp, reviewCommentsResp, reviewsResp, commitsResp] =
    await Promise.all([
      githubRequest<RawPr>(`${base}/pulls/${n}`, token),
      githubRequest<RawFile[]>(`${base}/pulls/${n}/files?per_page=100`, token),
      githubRequest<RawComment[]>(`${base}/issues/${n}/comments?per_page=100`, token),
      githubRequest<RawComment[]>(`${base}/pulls/${n}/comments?per_page=100`, token),
      githubRequest<RawReview[]>(`${base}/pulls/${n}/reviews?per_page=100`, token),
      githubRequest<RawCommit[]>(`${base}/pulls/${n}/commits?per_page=50`, token),
    ]);

  const raw = prResp.data;
  const files = filesResp.data.map((f) => ({
    filename: f.filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    changes: f.changes,
    patch: f.patch ?? null,
    previousFilename: f.previous_filename ?? null,
  }));
  const commentsList = [
    ...issueCommentsResp.data.map((c) => mapComment(c, false)),
    ...reviewCommentsResp.data.map((c) => mapComment(c, true)),
  ].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const commits = commitsResp.data.map((c) => ({
    sha: c.sha,
    message: c.commit.message,
    authorName: c.author?.login || c.commit.author?.name || "Unknown",
    date: c.commit.author?.date ?? null,
    htmlUrl: c.html_url,
  }));

  return {
    ...mapPrSummary(raw),
    body: raw.body ?? "",
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    changedFiles: raw.changed_files ?? files.length,
    commitsCount: raw.commits ?? commits.length,
    mergeable: raw.mergeable ?? null,
    mergeableState: raw.mergeable_state ?? null,
    files,
    commentsList,
    reviews: reviewsResp.data.map(mapReview),
    commits,
  };
}

export async function submitPullRequestReview(options: {
  repoUrl: string;
  pullNumber: number;
  event: PrReviewEvent;
  body?: string;
}): Promise<GithubPullRequestReviewDTO> {
  const token = requireGithubToken("submit pull request reviews");
  const { owner, repo } = parseRepoAndTarget(options.repoUrl);

  if ((options.event === "REQUEST_CHANGES" || options.event === "COMMENT") && !options.body?.trim()) {
    throw new GithubApiError(
      options.event === "REQUEST_CHANGES"
        ? "Please include review feedback when requesting changes."
        : "Please include a comment body for a review comment.",
      400
    );
  }

  const resp = await githubRequest<RawReview>(
    `/repos/${owner}/${repo}/pulls/${options.pullNumber}/reviews`,
    token,
    {
      method: "POST",
      permissionHint: "Ensure GITHUB_TOKEN has Pull requests: Read & Write access.",
      body: JSON.stringify({ event: options.event, body: options.body?.trim() || undefined }),
    }
  );
  return mapReview(resp.data);
}

export async function createPullRequestComment(options: {
  repoUrl: string;
  pullNumber: number;
  body: string;
}): Promise<GithubPullRequestCommentDTO> {
  const token = requireGithubToken("comment on pull requests");
  const { owner, repo } = parseRepoAndTarget(options.repoUrl);
  const resp = await githubRequest<RawComment>(
    `/repos/${owner}/${repo}/issues/${options.pullNumber}/comments`,
    token,
    {
      method: "POST",
      permissionHint: "Ensure GITHUB_TOKEN has Pull requests: Read & Write (or Issues: Read & Write) access.",
      body: JSON.stringify({ body: options.body.trim() }),
    }
  );
  return mapComment(resp.data, false);
}

export async function mergePullRequest(options: {
  repoUrl: string;
  pullNumber: number;
  mergeMethod?: PrMergeMethod;
  commitTitle?: string;
  commitMessage?: string;
}): Promise<MergePrResultDTO> {
  const token = requireGithubToken("merge pull requests");
  const { owner, repo } = parseRepoAndTarget(options.repoUrl);
  const resp = await githubRequest<MergePrResultDTO>(
    `/repos/${owner}/${repo}/pulls/${options.pullNumber}/merge`,
    token,
    {
      method: "PUT",
      permissionHint: "Ensure GITHUB_TOKEN has Pull requests: Read & Write and Contents: Read & Write access.",
      body: JSON.stringify({
        merge_method: options.mergeMethod ?? "squash",
        ...(options.commitTitle ? { commit_title: options.commitTitle } : {}),
        ...(options.commitMessage ? { commit_message: options.commitMessage } : {}),
      }),
    }
  );
  return { merged: resp.data.merged, sha: resp.data.sha, message: resp.data.message };
}
