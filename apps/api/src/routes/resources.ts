import { Router } from "express";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import type { ResourceType } from "@repo/shared";
import { db } from "../db/index.js";
import { resourceFiles, resources } from "../db/schema.js";
import {
  createDayUnlockChecker,
  parseDayFilters,
} from "../lib/routeHelpers.js";

const DAY_VISIBILITY_COLUMNS = {
  id: true,
  dayNumber: true,
  title: true,
  publishedAt: true,
  passwordHash: true,
} as const;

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
