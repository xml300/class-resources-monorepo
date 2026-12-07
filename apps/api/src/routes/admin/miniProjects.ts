import { Router } from "express";
import { asc, eq } from "drizzle-orm";
import { createMiniProjectSchema, updateMiniProjectSchema } from "@repo/shared";
import { db } from "../../db/index.js";
import { miniProjects } from "../../db/schema.js";
import { parseBody } from "../../lib/routeHelpers.js";

export const adminMiniProjectsRouter = Router();

const DAY_SUMMARY_WITH = {
  day: { columns: { id: true, dayNumber: true, title: true } },
} as const;

const MINI_PROJECT_URL_FIELDS = [
  "starterRepoUrl", "demoUrl", "specUrl", "solutionUrl", "attachmentUrl",
] as const;

adminMiniProjectsRouter.get("/mini-projects", async (_req, res, next) => {
  try {
    const rows = await db.query.miniProjects.findMany({
      orderBy: [asc(miniProjects.order), asc(miniProjects.createdAt)],
      with: DAY_SUMMARY_WITH,
    });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

adminMiniProjectsRouter.get("/mini-projects/:id", async (req, res, next) => {
  try {
    const row = await db.query.miniProjects.findFirst({
      where: eq(miniProjects.id, req.params.id),
      with: DAY_SUMMARY_WITH,
    });
    if (!row) return void res.status(404).json({ error: "Mini project not found" });
    res.json(row);
  } catch (err) {
    next(err);
  }
});

adminMiniProjectsRouter.post("/mini-projects", async (req, res, next) => {
  try {
    const d = parseBody(createMiniProjectSchema, req.body, res);
    if (!d) return;

    const [created] = await db
      .insert(miniProjects)
      .values({
        title: d.title,
        summary: d.summary ?? null,
        instructions: d.instructions ?? null,
        milestones: d.milestones ?? [],
        starterRepoUrl: d.starterRepoUrl || null,
        demoUrl: d.demoUrl || null,
        specUrl: d.specUrl || null,
        solutionUrl: d.solutionUrl || null,
        attachmentUrl: d.attachmentUrl || null,
        dayId: d.dayId ?? null,
        difficulty: d.difficulty,
        estimatedMinutes: d.estimatedMinutes ?? null,
        tags: d.tags ?? [],
        dueDate: d.dueDate ? new Date(d.dueDate) : null,
        order: d.order,
        publishedAt: d.publishedAt ? new Date(d.publishedAt) : null,
      })
      .returning();

    const withDay = await db.query.miniProjects.findFirst({
      where: eq(miniProjects.id, created.id),
      with: DAY_SUMMARY_WITH,
    });
    res.status(201).json(withDay);
  } catch (err) {
    next(err);
  }
});

adminMiniProjectsRouter.patch("/mini-projects/:id", async (req, res, next) => {
  try {
    const d = parseBody(updateMiniProjectSchema, req.body, res);
    if (!d) return;

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const key of ["title", "milestones", "difficulty", "tags", "order"] as const) {
      if (d[key] !== undefined) updates[key] = d[key];
    }
    for (const key of ["summary", "instructions", "dayId", "estimatedMinutes"] as const) {
      if (d[key] !== undefined) updates[key] = d[key] ?? null;
    }
    for (const key of MINI_PROJECT_URL_FIELDS) {
      if (d[key] !== undefined) updates[key] = d[key] || null;
    }
    if (d.dueDate !== undefined) updates.dueDate = d.dueDate ? new Date(d.dueDate) : null;
    if (d.publishedAt !== undefined) updates.publishedAt = d.publishedAt ? new Date(d.publishedAt) : null;

    const [updated] = await db
      .update(miniProjects)
      .set(updates)
      .where(eq(miniProjects.id, req.params.id))
      .returning();
    if (!updated) return void res.status(404).json({ error: "Mini project not found" });

    const withDay = await db.query.miniProjects.findFirst({
      where: eq(miniProjects.id, updated.id),
      with: DAY_SUMMARY_WITH,
    });
    res.json(withDay);
  } catch (err) {
    next(err);
  }
});

adminMiniProjectsRouter.delete("/mini-projects/:id", async (req, res, next) => {
  try {
    const [deleted] = await db
      .delete(miniProjects)
      .where(eq(miniProjects.id, req.params.id))
      .returning();
    if (!deleted) return void res.status(404).json({ error: "Mini project not found" });
    res.json({ deleted: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
});
