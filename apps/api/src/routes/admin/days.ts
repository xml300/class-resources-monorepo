import { Router } from "express";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import { createDaySchema, updateDaySchema } from "@repo/shared";
import { db } from "../../db/index.js";
import { days, resources } from "../../db/schema.js";
import { hashDayPassword } from "../../lib/dayPassword.js";
import {
  isPgUniqueViolation,
  parseBody,
  serializeResource,
} from "../../lib/routeHelpers.js";

export const adminDaysRouter = Router();

const DAY_WITH_RESOURCES = {
  resources: {
    orderBy: [asc(resources.order), asc(resources.createdAt)],
    with: { files: { columns: { id: true as const } } },
  },
};

function serializeAdminDay<
  T extends { passwordHash: string | null; resources?: Array<{ files?: Array<{ id: string }> }> },
>(day: T) {
  const { passwordHash, resources: dayResources, ...rest } = day;
  return {
    ...rest,
    ...(dayResources !== undefined ? { resources: dayResources.map(serializeResource) } : {}),
    hasPassword: Boolean(passwordHash),
    isLocked: false,
  };
}

adminDaysRouter.get("/days", async (_req, res, next) => {
  try {
    const allDays = await db.query.days.findMany({
      orderBy: [asc(days.dayNumber)],
      with: DAY_WITH_RESOURCES,
    });
    res.json(allDays.map(serializeAdminDay));
  } catch (err) {
    next(err);
  }
});

adminDaysRouter.get("/days/:id", async (req, res, next) => {
  try {
    const day = await db.query.days.findFirst({
      where: eq(days.id, req.params.id),
      with: DAY_WITH_RESOURCES,
    });
    if (!day) return void res.status(404).json({ error: "Day not found" });
    res.json(serializeAdminDay(day));
  } catch (err) {
    next(err);
  }
});

adminDaysRouter.post("/days", async (req, res, next) => {
  try {
    const data = parseBody(createDaySchema, req.body, res);
    if (!data) return;

    const passwordHash = data.password?.trim() ? hashDayPassword(data.password.trim()) : null;
    const [created] = await db
      .insert(days)
      .values({
        dayNumber: data.dayNumber,
        title: data.title,
        date: data.date ? new Date(data.date) : null,
        summary: data.summary ?? null,
        passwordHash,
        publishedAt: data.publishedAt ? new Date(data.publishedAt) : null,
      })
      .returning();

    res.status(201).json({ ...serializeAdminDay(created), resources: [] });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return void res.status(409).json({ error: "A day with this day number already exists" });
    }
    next(err);
  }
});

adminDaysRouter.patch("/days/:id", async (req, res, next) => {
  try {
    const data = parseBody(updateDaySchema, req.body, res);
    if (!data) return;

    const existing = await db.query.days.findFirst({ where: eq(days.id, req.params.id) });
    if (!existing) return void res.status(404).json({ error: "Day not found" });

    const now = new Date();
    const nextPublishedAt =
      data.publishedAt !== undefined ? (data.publishedAt ? new Date(data.publishedAt) : null) : undefined;

    const updates: Record<string, unknown> = { updatedAt: now };
    if (data.dayNumber !== undefined) updates.dayNumber = data.dayNumber;
    if (data.title !== undefined) updates.title = data.title;
    if (data.date !== undefined) updates.date = data.date ? new Date(data.date) : null;
    if (data.summary !== undefined) updates.summary = data.summary ?? null;
    if (nextPublishedAt !== undefined) updates.publishedAt = nextPublishedAt;
    if (data.password !== undefined) {
      updates.passwordHash = data.password?.trim() ? hashDayPassword(data.password.trim()) : null;
    }

    const updated = await db.transaction(async (tx) => {
      const [updatedDay] = await tx
        .update(days)
        .set(updates)
        .where(eq(days.id, req.params.id))
        .returning();

      if (
        nextPublishedAt !== undefined &&
        nextPublishedAt !== null &&
        (existing.publishedAt?.getTime() ?? null) !== nextPublishedAt.getTime()
      ) {
        const wasScheduled = existing.publishedAt !== null && existing.publishedAt > now;
        const resourceCondition =
          wasScheduled && nextPublishedAt <= now
            ? or(isNull(resources.publishedAt), gt(resources.publishedAt, now))
            : isNull(resources.publishedAt);

        await tx
          .update(resources)
          .set({ publishedAt: nextPublishedAt, updatedAt: now })
          .where(and(eq(resources.dayId, updatedDay.id), resourceCondition));
      }
      return updatedDay;
    });

    res.json(serializeAdminDay(updated));
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return void res.status(409).json({ error: "A day with this day number already exists" });
    }
    next(err);
  }
});

adminDaysRouter.delete("/days/:id", async (req, res, next) => {
  try {
    const [deleted] = await db.delete(days).where(eq(days.id, req.params.id)).returning();
    if (!deleted) return void res.status(404).json({ error: "Day not found" });
    res.json({ deleted: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
});
