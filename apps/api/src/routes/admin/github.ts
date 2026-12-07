import { Router } from "express";
import {
  createPrCommentSchema,
  mergePrSchema,
  submitPrReviewSchema,
  type GithubRepoSuggestionDTO,
} from "@repo/shared";
import { db } from "../../db/index.js";
import { env } from "../../env.js";
import { parseGithubRepoUrl } from "../../lib/githubUrl.js";
import { parseBody, parsePositiveInt } from "../../lib/routeHelpers.js";
import {
  createPullRequestComment,
  getPullRequestDetail,
  listPullRequests,
  mergePullRequest,
  submitPullRequestReview,
} from "../../services/githubPr.js";

export const adminGithubRouter = Router();

function resolveRepoUrl(queryRepo: unknown): string {
  return typeof queryRepo === "string" && queryRepo.trim()
    ? queryRepo.trim()
    : env.GITHUB_DEFAULT_REPO.trim();
}

adminGithubRouter.get("/github/status", (_req, res) => {
  res.json({
    configured: Boolean(env.GITHUB_TOKEN.trim()),
    defaultRepoUrl: env.GITHUB_DEFAULT_REPO.trim() || null,
    defaultBranch: env.GITHUB_DEFAULT_BRANCH.trim() || "main",
  });
});

adminGithubRouter.get("/github/repos", async (_req, res, next) => {
  try {
    const suggestions = new Map<string, GithubRepoSuggestionDTO>();
    const addCandidate = (rawUrl: string | null | undefined, label: string) => {
      if (!rawUrl?.trim()) return;
      try {
        const parsed = parseGithubRepoUrl(rawUrl);
        if (!suggestions.has(parsed.canonicalRepoUrl)) {
          suggestions.set(parsed.canonicalRepoUrl, {
            repoUrl: parsed.canonicalRepoUrl,
            owner: parsed.owner,
            repo: parsed.repo,
            label,
          });
        }
      } catch {
        // Ignore non-GitHub URLs
      }
    };

    if (env.GITHUB_DEFAULT_REPO.trim()) addCandidate(env.GITHUB_DEFAULT_REPO, "Default Repo");

    const [resourceRows, projectRows] = await Promise.all([
      db.query.resources.findMany({ columns: { githubRepoUrl: true, title: true } }),
      db.query.miniProjects.findMany({ columns: { starterRepoUrl: true, title: true } }),
    ]);

    for (const r of resourceRows) addCandidate(r.githubRepoUrl, r.title);
    for (const p of projectRows) addCandidate(p.starterRepoUrl, p.title);
    res.json(Array.from(suggestions.values()));
  } catch (err) {
    next(err);
  }
});

adminGithubRouter.get("/github/prs", async (req, res, next) => {
  try {
    const repoUrl = resolveRepoUrl(req.query.repoUrl);
    if (!repoUrl) return void res.status(400).json({ error: "GitHub repository URL is required" });
    const rawState = typeof req.query.state === "string" ? req.query.state.toLowerCase() : "open";
    const state = rawState === "closed" || rawState === "all" ? rawState : "open";
    res.json(await listPullRequests({ repoUrl, state }));
  } catch (err) {
    next(err);
  }
});

adminGithubRouter.get("/github/prs/:number", async (req, res, next) => {
  try {
    const pullNumber = parsePositiveInt(req.params.number);
    if (!pullNumber) return void res.status(400).json({ error: "Invalid pull request number" });
    const repoUrl = resolveRepoUrl(req.query.repoUrl);
    if (!repoUrl) return void res.status(400).json({ error: "GitHub repository URL is required" });
    res.json(await getPullRequestDetail({ repoUrl, pullNumber }));
  } catch (err) {
    next(err);
  }
});

adminGithubRouter.post("/github/prs/:number/reviews", async (req, res, next) => {
  try {
    const pullNumber = parsePositiveInt(req.params.number);
    if (!pullNumber) return void res.status(400).json({ error: "Invalid pull request number" });
    const data = parseBody(submitPrReviewSchema, req.body, res);
    if (!data) return;
    res.status(201).json(await submitPullRequestReview({ ...data, pullNumber }));
  } catch (err) {
    next(err);
  }
});

adminGithubRouter.post("/github/prs/:number/comments", async (req, res, next) => {
  try {
    const pullNumber = parsePositiveInt(req.params.number);
    if (!pullNumber) return void res.status(400).json({ error: "Invalid pull request number" });
    const data = parseBody(createPrCommentSchema, req.body, res);
    if (!data) return;
    res.status(201).json(await createPullRequestComment({ ...data, pullNumber }));
  } catch (err) {
    next(err);
  }
});

adminGithubRouter.post("/github/prs/:number/merge", async (req, res, next) => {
  try {
    const pullNumber = parsePositiveInt(req.params.number);
    if (!pullNumber) return void res.status(400).json({ error: "Invalid pull request number" });
    const data = parseBody(mergePrSchema, req.body, res);
    if (!data) return;
    res.json(await mergePullRequest({ ...data, pullNumber }));
  } catch (err) {
    next(err);
  }
});
