import { Router } from "express";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { db } from "../db/index.js";
import { miniProjects } from "../db/schema.js";
import { isGithubRepoUrl } from "../lib/githubUrl.js";
import { createDayUnlockChecker, parseDayFilters } from "../lib/routeHelpers.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { pullFilesFromGithub } from "../services/githubPull.js";

export const miniProjectsRouter = Router();

const starterPullLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  keyPrefix: "project-pull-github",
  message: "Too many GitHub pull requests. Please wait a moment and try again.",
});

const DAY_COLUMNS = {
  id: true,
  dayNumber: true,
  title: true,
  publishedAt: true,
  passwordHash: true,
} as const;

function serializeDay<
  T extends { id: string; dayNumber: number; title: string; publishedAt: Date | null } | null,
>(day: T, now: Date) {
  return day?.publishedAt && day.publishedAt <= now
    ? { id: day.id, dayNumber: day.dayNumber, title: day.title }
    : null;
}

miniProjectsRouter.get("/", async (req, res, next) => {
  try {
    const now = new Date();
    const { dayId, dayNumber } = parseDayFilters(req.query);
    const isUnlocked = createDayUnlockChecker(req);

    const rows = await db.query.miniProjects.findMany({
      where: and(
        isNotNull(miniProjects.publishedAt),
        lte(miniProjects.publishedAt, now),
        ...(dayId ? [eq(miniProjects.dayId, dayId)] : [])
      ),
      orderBy: [asc(miniProjects.order), asc(miniProjects.createdAt)],
      with: { day: { columns: DAY_COLUMNS } },
    });

    const visible = rows
      .filter((row) => {
        if (dayNumber !== null && row.day?.dayNumber !== dayNumber) return false;
        if (row.day && (!row.day.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day))) {
          return false;
        }
        return true;
      })
      .map(({ day, ...project }) => ({ ...project, day: serializeDay(day, now) }));

    res.json(visible);
  } catch (err) {
    next(err);
  }
});

miniProjectsRouter.get("/:id", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const row = await db.query.miniProjects.findFirst({
      where: and(
        eq(miniProjects.id, req.params.id),
        isNotNull(miniProjects.publishedAt),
        lte(miniProjects.publishedAt, now)
      ),
      with: { day: { columns: DAY_COLUMNS } },
    });

    if (!row) return void res.status(404).json({ error: "Mini project not found" });
    if (row.day && (!row.day.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day))) {
      return void res.status(404).json({ error: "Mini project not found" });
    }

    const { day, ...project } = row;
    res.json({ ...project, day: serializeDay(day, now) });
  } catch (err) {
    next(err);
  }
});

miniProjectsRouter.post("/:id/pull-github", starterPullLimiter, async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const row = await db.query.miniProjects.findFirst({
      where: and(
        eq(miniProjects.id, req.params.id),
        isNotNull(miniProjects.publishedAt),
        lte(miniProjects.publishedAt, now)
      ),
      with: { day: { columns: DAY_COLUMNS } },
    });

    if (!row) return void res.status(404).json({ error: "Mini project not found" });
    if (row.day && (!row.day.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day))) {
      return void res.status(404).json({ error: "Mini project not found" });
    }
    if (!isGithubRepoUrl(row.starterRepoUrl)) {
      return void res.status(400).json({ error: "This mini project is not linked to a GitHub starter repository." });
    }

    const pulled = await pullFilesFromGithub({ repoUrl: row.starterRepoUrl!.trim() });
    res.json({
      files: pulled.files.map((f) => ({ path: f.path, content: f.content })),
      commitSha: pulled.commitSha,
      branch: pulled.branch,
      folderUrl: pulled.folderUrl,
      suggestedRunCommand: pulled.suggestedRunCommand,
      pulledAt: pulled.pulledAt,
    });
  } catch (err) {
    next(err);
  }
});
