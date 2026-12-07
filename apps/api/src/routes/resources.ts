import { Router } from "express";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import type { ResourceType } from "@repo/shared";
import { db } from "../db/index.js";
import { resourceFiles, resources } from "../db/schema.js";
import { isGithubRepoUrl } from "../lib/githubUrl.js";
import {
  createDayUnlockChecker,
  formatPullResult,
  parseDayFilters,
} from "../lib/routeHelpers.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { pullFilesFromGithub } from "../services/githubPull.js";

const DAY_VISIBILITY_COLUMNS = {
  id: true,
  dayNumber: true,
  title: true,
  publishedAt: true,
  passwordHash: true,
} as const;

const githubPullLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  keyPrefix: "code-pull-github",
  message: "Too many GitHub pull requests. Please wait a moment and try again.",
});

function createTypedResourceRouter(opts: {
  type: ResourceType;
  notFoundLabel: string;
  includeFiles?: boolean;
}) {
  const router = Router();

  router.get("/", async (req, res, next) => {
    try {
      const now = new Date();
      const { dayId, dayNumber } = parseDayFilters(req.query);
      const isUnlocked = createDayUnlockChecker(req);

      const conditions = [
        eq(resources.type, opts.type),
        isNotNull(resources.publishedAt),
        lte(resources.publishedAt, now),
        ...(dayId ? [eq(resources.dayId, dayId)] : []),
      ];

      const rows = await db.query.resources.findMany({
        where: and(...conditions),
        orderBy: [asc(resources.order), asc(resources.createdAt)],
        with: {
          day: { columns: DAY_VISIBILITY_COLUMNS },
          ...(opts.includeFiles ? { files: { columns: { id: true } } } : {}),
        },
      });

      const visible = rows
        .filter(
          (r) =>
            r.day?.publishedAt &&
            r.day.publishedAt <= now &&
            (dayNumber === null || r.day.dayNumber === dayNumber) &&
            isUnlocked(r.day)
        )
        .sort(
          (a, b) =>
            a.day.dayNumber - b.day.dayNumber ||
            a.order - b.order ||
            a.createdAt.getTime() - b.createdAt.getTime()
        )
        .map((row) => {
          const { day, ...rest } = row;
          const files = "files" in rest ? (rest.files as Array<{ id: string }>) : undefined;
          if ("files" in rest) delete (rest as Record<string, unknown>).files;
          return {
            ...rest,
            ...(opts.includeFiles ? { fileCount: files?.length ?? 0 } : {}),
            day: { id: day.id, dayNumber: day.dayNumber, title: day.title },
          };
        });

      res.json(visible);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const now = new Date();
      const isUnlocked = createDayUnlockChecker(req);
      const row = await db.query.resources.findFirst({
        where: and(
          eq(resources.id, req.params.id),
          eq(resources.type, opts.type),
          isNotNull(resources.publishedAt),
          lte(resources.publishedAt, now)
        ),
        with: {
          day: { columns: DAY_VISIBILITY_COLUMNS },
          ...(opts.includeFiles ? { files: { orderBy: [asc(resourceFiles.path)] } } : {}),
        },
      });

      if (!row?.day?.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day)) {
        return void res.status(404).json({ error: `${opts.notFoundLabel} not found` });
      }

      const { day, ...rest } = row;
      const files = "files" in rest ? (rest.files as unknown[]) : undefined;
      res.json({
        ...rest,
        ...(opts.includeFiles ? { fileCount: files?.length ?? 0, files } : {}),
        day: { id: day.id, dayNumber: day.dayNumber, title: day.title },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export const codeRouter = createTypedResourceRouter({
  type: "CODE",
  notFoundLabel: "Code resource",
  includeFiles: true,
});

codeRouter.post("/:id/pull-github", githubPullLimiter, async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const row = await db.query.resources.findFirst({
      where: and(
        eq(resources.id, req.params.id),
        eq(resources.type, "CODE"),
        isNotNull(resources.publishedAt),
        lte(resources.publishedAt, now)
      ),
      with: { day: { columns: DAY_VISIBILITY_COLUMNS } },
    });

    if (!row?.day?.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day)) {
      return void res.status(404).json({ error: "Code resource not found" });
    }

    const linkedRepoUrl = row.githubRepoUrl?.trim()
      ? row.githubRepoUrl.trim()
      : isGithubRepoUrl(row.url)
        ? row.url!.trim()
        : null;

    if (!linkedRepoUrl) {
      return void res.status(400).json({ error: "This code resource is not linked to a GitHub repository." });
    }

    const pulled = await pullFilesFromGithub({
      repoUrl: linkedRepoUrl,
      branch: row.githubBranch ?? undefined,
      targetPath: row.githubPath ?? undefined,
    });
    const nextRunCommand = row.runCommand || pulled.suggestedRunCommand;

    const { updatedRow, savedFiles } = await db.transaction(async (tx) => {
      await tx.delete(resourceFiles).where(eq(resourceFiles.resourceId, row.id));
      const insertedFiles = await tx
        .insert(resourceFiles)
        .values(pulled.files.map((f) => ({ resourceId: row.id, ...f })))
        .returning();
      const [updated] = await tx
        .update(resources)
        .set({
          runCommand: nextRunCommand,
          githubRepoUrl: pulled.repoUrl,
          githubBranch: pulled.branch,
          githubPath: pulled.targetPath,
          githubCommitSha: pulled.commitSha,
          githubPushedAt: new Date(pulled.pulledAt),
          updatedAt: new Date(),
        })
        .where(eq(resources.id, row.id))
        .returning();
      insertedFiles.sort((a, b) => a.path.localeCompare(b.path));
      return { updatedRow: updated, savedFiles: insertedFiles };
    });

    res.json({
      resource: {
        ...updatedRow,
        fileCount: savedFiles.length,
        files: savedFiles,
        day: { id: row.day.id, dayNumber: row.day.dayNumber, title: row.day.title },
      },
      pull: formatPullResult(row.id, pulled, nextRunCommand),
    });
  } catch (err) {
    next(err);
  }
});

export const exercisesRouter = createTypedResourceRouter({
  type: "ASSIGNMENT",
  notFoundLabel: "Coding exercise",
});

export const resourcesRouter = Router();

resourcesRouter.get("/:id", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const row = await db.query.resources.findFirst({
      where: and(
        eq(resources.id, req.params.id),
        isNotNull(resources.publishedAt),
        lte(resources.publishedAt, now)
      ),
      with: { day: { columns: DAY_VISIBILITY_COLUMNS } },
    });

    if (!row?.day?.publishedAt || row.day.publishedAt > now || !isUnlocked(row.day)) {
      return void res.status(404).json({ error: "Resource not found" });
    }

    const { day, ...resource } = row;
    res.json({
      ...resource,
      day: { id: day.id, dayNumber: day.dayNumber, title: day.title },
    });
  } catch (err) {
    next(err);
  }
});
