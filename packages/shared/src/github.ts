import { z } from "zod";
import { nullableTrimmed, optionalTrimmed } from "./resources.js";

const repoUrlField = z.string().trim().min(1, "GitHub repository URL is required").max(500);

const githubTargetFields = {
  repoUrl: repoUrlField,
  branch: optionalTrimmed(100),
  targetPath: z.string().trim().max(300).optional().default(""),
};

export const pushResourceToGithubSchema = z.object({
  ...githubTargetFields,
  commitMessage: optionalTrimmed(300),
});
export type PushResourceToGithubInput = z.infer<typeof pushResourceToGithubSchema>;

export const pullResourceFromGithubSchema = z.object(githubTargetFields);
export type PullResourceFromGithubInput = z.infer<typeof pullResourceFromGithubSchema>;

export const importGithubResourceSchema = z.object({
  ...githubTargetFields,
  title: optionalTrimmed(200),
  description: nullableTrimmed(1000),
  runCommand: nullableTrimmed(300),
  publishedAt: z.string().nullable().optional(),
});
export type ImportGithubResourceInput = z.infer<typeof importGithubResourceSchema>;

export const PR_REVIEW_EVENTS = ["APPROVE", "REQUEST_CHANGES", "COMMENT"] as const;
export type PrReviewEvent = (typeof PR_REVIEW_EVENTS)[number];

export const submitPrReviewSchema = z.object({
  repoUrl: repoUrlField,
  event: z.enum(PR_REVIEW_EVENTS),
  body: z.string().trim().max(10_000).optional().default(""),
});
export type SubmitPrReviewInput = z.infer<typeof submitPrReviewSchema>;

export const createPrCommentSchema = z.object({
  repoUrl: repoUrlField,
  body: z.string().trim().min(1, "Comment cannot be empty").max(10_000),
});
export type CreatePrCommentInput = z.infer<typeof createPrCommentSchema>;

export const PR_MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type PrMergeMethod = (typeof PR_MERGE_METHODS)[number];

export const mergePrSchema = z.object({
  repoUrl: repoUrlField,
  mergeMethod: z.enum(PR_MERGE_METHODS).optional().default("squash"),
  commitTitle: optionalTrimmed(200),
  commitMessage: optionalTrimmed(2000),
});
export type MergePrInput = z.infer<typeof mergePrSchema>;

export interface GithubSyncTargetDTO {
  repoUrl: string;
  owner: string;
  repo: string;
  branch: string;
  targetPath: string;
  folderUrl: string;
  commitSha: string;
  commitUrl: string;
}

export interface PushToGithubResultDTO extends GithubSyncTargetDTO {
  filesPushed: number;
  pushedAt: string;
}

export interface GithubStatusDTO {
  configured: boolean;
  defaultRepoUrl: string | null;
  defaultBranch: string;
}

export interface PullFromGithubResultDTO extends GithubSyncTargetDTO {
  resourceId?: string;
  filesPulled: number;
  skippedCount: number;
  skippedSample: Array<{ path: string; reason: string }>;
  runCommand: string | null;
  pulledAt: string;
}

export interface GithubRepoSuggestionDTO {
  repoUrl: string;
  owner: string;
  repo: string;
  label: string;
}

export interface GithubUserDTO {
  login: string;
  avatarUrl: string;
  htmlUrl: string;
}

export interface GithubLabelDTO {
  name: string;
  color: string;
}

export interface GithubPullRequestSummaryDTO {
  number: number;
  title: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  htmlUrl: string;
  user: GithubUserDTO | null;
  headRef: string;
  headSha: string;
  baseRef: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  comments: number;
  reviewComments: number;
  labels: GithubLabelDTO[];
}

export interface GithubPullRequestFileDTO {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
  previousFilename?: string | null;
}

export interface GithubPullRequestCommentDTO {
  id: number;
  body: string;
  user: GithubUserDTO | null;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
  path?: string | null;
  line?: number | null;
  isReviewComment: boolean;
}

export interface GithubPullRequestReviewDTO {
  id: number;
  state: string;
  body: string;
  user: GithubUserDTO | null;
  submittedAt: string | null;
  htmlUrl: string;
}

export interface GithubPullRequestCommitDTO {
  sha: string;
  message: string;
  authorName: string;
  date: string | null;
  htmlUrl: string;
}

export interface GithubPullRequestDetailDTO extends GithubPullRequestSummaryDTO {
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commitsCount: number;
  mergeable: boolean | null;
  mergeableState: string | null;
  files: GithubPullRequestFileDTO[];
  commentsList: GithubPullRequestCommentDTO[];
  reviews: GithubPullRequestReviewDTO[];
  commits: GithubPullRequestCommitDTO[];
}

export interface MergePrResultDTO {
  merged: boolean;
  sha: string;
  message: string;
}
