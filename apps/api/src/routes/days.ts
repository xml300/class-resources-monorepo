import { Router, type Response } from "express";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import { unlockDaySchema } from "@repo/shared";
import { db } from "../db/index.js";
import { days, dayUnlockAttempts, resources } from "../db/schema.js";
import {
  getClientIp,
  getPasswordFingerprint,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_ATTEMPTS,
  readUnlockedDaysCookie,
  verifyDayPassword,
  writeUnlockedDaysCookie,
} from "../lib/dayPassword.js";
import {
  createDayUnlockChecker,
  parseBody,
  serializeResource,
} from "../lib/routeHelpers.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import {
  extractGoogleDriveFileId,
  fetchRemoteMarkdown,
  isMarkdownUrl,
} from "../lib/driveMarkdown.js";

export const daysRouter = Router();

const unlockRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  keyPrefix: "day-unlock",
  message: "Too many unlock requests from your device. Please wait a minute and try again.",
});

const publishedResourcesWith = (now: Date) => ({
  resources: {
    where: and(isNotNull(resources.publishedAt), lte(resources.publishedAt, now)),
    orderBy: [asc(resources.order), asc(resources.createdAt)],
    with: { files: { columns: { id: true as const } } },
  },
});

function serializePublicDay<
  T extends {
    id: string;
    passwordHash: string | null;
    summary: string | null;
    resources: Array<Record<string, unknown> & { files?: Array<{ id: string }> }>;
  },
>(isUnlocked: (day: { id: string; passwordHash: string | null }) => boolean, day: T) {
  const { passwordHash, resources: dayResources, ...rest } = day;
  const hasPassword = Boolean(passwordHash);
  if (!isUnlocked({ id: day.id, passwordHash })) {
    return { ...rest, summary: null, resources: [], hasPassword, isLocked: true };
  }
  return {
    ...rest,
    resources: dayResources.map(serializeResource),
    hasPassword,
    isLocked: false,
  };
}

function sendLockedResponse(res: Response, lockedUntil: Date, now: Date) {
  const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
  res.setHeader("Retry-After", String(retryAfterSeconds));
  res.status(423).json({
    error: "Too many unsuccessful password attempts. Access is temporarily locked.",
    retryAfterSeconds,
    lockedUntil: lockedUntil.toISOString(),
    remainingAttempts: 0,
  });
}

daysRouter.get("/", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const publishedDays = await db.query.days.findMany({
      where: and(isNotNull(days.publishedAt), lte(days.publishedAt, now)),
      orderBy: [asc(days.dayNumber)],
      with: publishedResourcesWith(now),
    });
    res.json(publishedDays.map((day) => serializePublicDay(isUnlocked, day)));
  } catch (err) {
    next(err);
  }
});

daysRouter.get("/:id", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const day = await db.query.days.findFirst({
      where: and(eq(days.id, req.params.id), isNotNull(days.publishedAt), lte(days.publishedAt, now)),
      with: publishedResourcesWith(now),
    });
    if (!day) return void res.status(404).json({ error: "Day not found" });
    res.json(serializePublicDay(isUnlocked, day));
  } catch (err) {
    next(err);
  }
});

daysRouter.post("/:id/unlock", unlockRateLimiter, async (req, res, next) => {
  try {
    const data = parseBody(unlockDaySchema, req.body, res, "Password is required");
    if (!data) return;

    const now = new Date();
    const day = await db.query.days.findFirst({
      where: and(eq(days.id, req.params.id), isNotNull(days.publishedAt), lte(days.publishedAt, now)),
    });
    if (!day) return void res.status(404).json({ error: "Day not found" });
    if (!day.passwordHash) return void res.json({ unlocked: true, dayId: day.id });

    const ipAddress = getClientIp(req);
    const existingAttempt = await db.query.dayUnlockAttempts.findFirst({
      where: and(eq(dayUnlockAttempts.dayId, day.id), eq(dayUnlockAttempts.ipAddress, ipAddress)),
    });

    if (existingAttempt?.lockedUntil && existingAttempt.lockedUntil > now) {
      return void sendLockedResponse(res, existingAttempt.lockedUntil, now);
    }

    if (!verifyDayPassword(data.password, day.passwordHash)) {
      const wasLocked = Boolean(existingAttempt?.lockedUntil && existingAttempt.lockedUntil <= now);
      const nextFailed = wasLocked ? 1 : (existingAttempt?.failedAttempts ?? 0) + 1;
      const lockedUntil =
        nextFailed >= MAX_FAILED_ATTEMPTS ? new Date(now.getTime() + LOCKOUT_DURATION_MS) : null;

      if (existingAttempt) {
        await db
          .update(dayUnlockAttempts)
          .set({ failedAttempts: nextFailed, lockedUntil, lastAttemptAt: now, updatedAt: now })
          .where(eq(dayUnlockAttempts.id, existingAttempt.id));
      } else {
        await db.insert(dayUnlockAttempts).values({
          dayId: day.id, ipAddress, failedAttempts: nextFailed, lockedUntil, lastAttemptAt: now,
        });
      }

      if (lockedUntil) return void sendLockedResponse(res, lockedUntil, now);
      return void res.status(401).json({
        error: "Incorrect password",
        remainingAttempts: MAX_FAILED_ATTEMPTS - nextFailed,
      });
    }

    if (existingAttempt) {
      await db
        .update(dayUnlockAttempts)
        .set({ failedAttempts: 0, lockedUntil: null, lastAttemptAt: now, updatedAt: now })
        .where(eq(dayUnlockAttempts.id, existingAttempt.id));
    }

    const unlockedMap = readUnlockedDaysCookie(req);
    unlockedMap[day.id] = getPasswordFingerprint(day.passwordHash);
    writeUnlockedDaysCookie(res, unlockedMap);
    res.json({ unlocked: true, dayId: day.id });
  } catch (err) {
    next(err);
  }
});

daysRouter.post("/:id/refresh", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const day = await db.query.days.findFirst({
      where: and(eq(days.id, req.params.id), isNotNull(days.publishedAt), lte(days.publishedAt, now)),
      with: publishedResourcesWith(now),
    });
    if (!day) return void res.status(404).json({ error: "Day not found" });
    if (!isUnlocked(day)) return void res.status(403).json({ error: "Day is locked" });

    const syncTargets = day.resources.filter(
      (r) =>
        r.url &&
        (extractGoogleDriveFileId(r.url) !== null || isMarkdownUrl(r.url)) &&
        (r.content !== null || isMarkdownUrl(r.url))
    );

    const updatedContents = new Map<string, string>();
    await Promise.allSettled(
      syncTargets.map(async (resource) => {
        if (!resource.url) return;
        const fresh = await fetchRemoteMarkdown(resource.url);
        if (fresh !== null) {
          await db
            .update(resources)
            .set({ content: fresh, updatedAt: new Date() })
            .where(eq(resources.id, resource.id));
          updatedContents.set(resource.id, fresh);
        }
      })
    );

    const refreshedDay = {
      ...day,
      resources: day.resources.map((r) =>
        updatedContents.has(r.id) ? { ...r, content: updatedContents.get(r.id)! } : r
      ),
    };
    res.json(serializePublicDay(isUnlocked, refreshedDay));
  } catch (err) {
    next(err);
  }
});

daysRouter.post("/:id/resources/:resourceId/refresh", async (req, res, next) => {
  try {
    const now = new Date();
    const isUnlocked = createDayUnlockChecker(req);
    const day = await db.query.days.findFirst({
      where: and(eq(days.id, req.params.id), isNotNull(days.publishedAt), lte(days.publishedAt, now)),
    });
    if (!day) return void res.status(404).json({ error: "Day not found" });
    if (!isUnlocked(day)) return void res.status(403).json({ error: "Day is locked" });

    const resource = await db.query.resources.findFirst({
      where: and(
        eq(resources.id, req.params.resourceId),
        eq(resources.dayId, day.id),
        isNotNull(resources.publishedAt),
        lte(resources.publishedAt, now)
      ),
    });
    if (!resource) return void res.status(404).json({ error: "Resource not found" });

    if (resource.url) {
      const fresh = await fetchRemoteMarkdown(resource.url);
      if (fresh !== null) {
        const [updated] = await db
          .update(resources)
          .set({ content: fresh, updatedAt: new Date() })
          .where(eq(resources.id, resource.id))
          .returning();
        return void res.json({ resource: updated });
      }
    }
    res.json({ resource });
  } catch (err) {
    next(err);
  }
});
