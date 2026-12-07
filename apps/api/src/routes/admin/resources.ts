import { Router } from "express";
import { asc, eq } from "drizzle-orm";
import {
  createResourceSchema,
  importGithubResourceSchema,
  pullResourceFromGithubSchema,
  pushResourceToGithubSchema,
  updateResourceSchema,
  uploadCodeFolderFilesSchema,
} from "@repo/shared";
import { db } from "../../db/index.js";
import { days, resourceFiles, resources } from "../../db/schema.js";
import {
  buildResourceFileRows,
  formatPullResult,
  parseBody,
} from "../../lib/routeHelpers.js";
import { pullFilesFromGithub } from "../../services/githubPull.js";
import { pushFilesToGithub } from "../../services/githubPush.js";

export const adminResourcesRouter = Router();

adminResourcesRouter.post("/days/:dayId/resources", async (req, res, next) => {
  try {
    const data = parseBody(createResourceSchema, req.body, res);
    if (!data) return;

    const existingDay = await db.query.days.findFirst({
      where: eq(days.id, req.params.dayId),
      columns: { id: true },
    });
    if (!existingDay) return void res.status(404).json({ error: "Day not found" });

    const created = await db.transaction(async (tx) => {
      const [resource] = await tx
        .insert(resources)
        .values({
          dayId: req.params.dayId,
          title: data.title,
          description: data.description ?? null,
          type: data.type,
          url: data.url ?? null,
          content: data.content ?? null,
          language: data.language ?? null,
          filename: data.filename ?? null,
          runCommand: data.runCommand ?? null,
          githubRepoUrl: data.githubRepoUrl ?? null,
          githubBranch: data.githubBranch ?? null,
          githubPath: data.githubPath ?? null,
          order: data.order,
          publishedAt: data.publishedAt ? new Date(data.publishedAt) : null,
        })
        .returning();

      if (data.files?.length) {
        const fileRows = buildResourceFileRows(resource.id, data.files);
        await tx.insert(resourceFiles).values(fileRows);
        return { ...resource, fileCount: fileRows.length };
      }
      return { ...resource, fileCount: 0 };
    });

    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

const RESOURCE_PATCH_FIELDS = [
  "title", "description", "type", "url", "content", "language", "filename",
  "runCommand", "githubRepoUrl", "githubBranch", "githubPath", "order",
] as const;

adminResourcesRouter.patch("/resources/:id", async (req, res, next) => {
  try {
    const data = parseBody(updateResourceSchema, req.body, res);
    if (!data) return;

    const existing = await db.query.resources.findFirst({
      where: eq(resources.id, req.params.id),
      with: { files: { columns: { id: true } } },
    });
    if (!existing) return void res.status(404).json({ error: "Resource not found" });

    const nextUrl = data.url !== undefined ? (data.url ?? null) : existing.url;
    const nextContent = data.content !== undefined ? (data.content ?? null) : existing.content;
    const nextHasFiles = data.files !== undefined ? data.files.length > 0 : existing.files.length > 0;
    if (!nextUrl && !nextContent && !nextHasFiles) {
      return void res
        .status(400)
        .json({ error: "URL, uploaded file, pasted code, or code folder is required" });
    }

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    for (const key of RESOURCE_PATCH_FIELDS) {
      if (data[key] !== undefined) updates[key] = data[key] ?? null;
    }
    if (data.publishedAt !== undefined) {
      updates.publishedAt = data.publishedAt ? new Date(data.publishedAt) : null;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(resources)
        .set(updates)
        .where(eq(resources.id, req.params.id))
        .returning();

      let fileCount = existing.files.length;
      if (data.files !== undefined) {
        await tx.delete(resourceFiles).where(eq(resourceFiles.resourceId, req.params.id));
        if (data.files.length > 0) {
          const fileRows = buildResourceFileRows(req.params.id, data.files);
          await tx.insert(resourceFiles).values(fileRows);
          fileCount = fileRows.length;
        } else {
          fileCount = 0;
        }
      }
      return { ...row, fileCount };
    });

    res.json(updated);
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.get("/resources/:id/files", async (req, res, next) => {
  try {
    const existing = await db.query.resources.findFirst({
      where: eq(resources.id, req.params.id),
      columns: { id: true },
    });
    if (!existing) return void res.status(404).json({ error: "Resource not found" });

    const files = await db.query.resourceFiles.findMany({
      where: eq(resourceFiles.resourceId, req.params.id),
      orderBy: [asc(resourceFiles.path)],
    });
    res.json(files);
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.put("/resources/:id/files", async (req, res, next) => {
  try {
    const data = parseBody(uploadCodeFolderFilesSchema, req.body, res);
    if (!data) return;

    const existing = await db.query.resources.findFirst({
      where: eq(resources.id, req.params.id),
      columns: { id: true },
    });
    if (!existing) return void res.status(404).json({ error: "Resource not found" });

    const fileRows = buildResourceFileRows(req.params.id, data.files);
    const savedFiles = await db.transaction(async (tx) => {
      await tx.delete(resourceFiles).where(eq(resourceFiles.resourceId, req.params.id));
      const inserted = await tx.insert(resourceFiles).values(fileRows).returning();
      const resourceUpdates: Record<string, unknown> = { updatedAt: new Date() };
      if (data.runCommand !== undefined) resourceUpdates.runCommand = data.runCommand ?? null;
      await tx.update(resources).set(resourceUpdates).where(eq(resources.id, req.params.id));
      return inserted;
    });

    savedFiles.sort((a, b) => a.path.localeCompare(b.path));
    res.json({ fileCount: savedFiles.length, files: savedFiles });
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.post("/resources/:id/push-github", async (req, res, next) => {
  try {
    const data = parseBody(pushResourceToGithubSchema, req.body, res);
    if (!data) return;

    const resource = await db.query.resources.findFirst({
      where: eq(resources.id, req.params.id),
      with: {
        day: { columns: { dayNumber: true, title: true } },
        files: { orderBy: [asc(resourceFiles.path)] },
      },
    });
    if (!resource) return void res.status(404).json({ error: "Resource not found" });

    let filesToPush = resource.files.map((f) => ({ path: f.path, content: f.content }));
    if (filesToPush.length === 0 && resource.content) {
      const fallbackName =
        resource.filename || `${resource.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "snippet"}.txt`;
      filesToPush = [{ path: fallbackName, content: resource.content }];
    }
    if (filesToPush.length === 0) {
      return void res.status(400).json({
        error: "This resource has no uploaded folder files or code content to push to GitHub.",
      });
    }

    const result = await pushFilesToGithub({
      repoUrl: data.repoUrl,
      branch: data.branch,
      targetPath: data.targetPath,
      commitMessage: data.commitMessage || `Day ${resource.day.dayNumber}: ${resource.title}`,
      files: filesToPush,
    });

    await db
      .update(resources)
      .set({
        githubRepoUrl: result.repoUrl,
        githubBranch: result.branch,
        githubPath: result.targetPath,
        githubCommitSha: result.commitSha,
        githubPushedAt: new Date(result.pushedAt),
        updatedAt: new Date(),
      })
      .where(eq(resources.id, resource.id));

    res.json(result);
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.post("/resources/:id/pull-github", async (req, res, next) => {
  try {
    const data = parseBody(pullResourceFromGithubSchema, req.body, res);
    if (!data) return;

    const resource = await db.query.resources.findFirst({ where: eq(resources.id, req.params.id) });
    if (!resource) return void res.status(404).json({ error: "Resource not found" });

    const pulled = await pullFilesFromGithub(data);
    const nextRunCommand = resource.runCommand || pulled.suggestedRunCommand;

    await db.transaction(async (tx) => {
      await tx.delete(resourceFiles).where(eq(resourceFiles.resourceId, resource.id));
      await tx.insert(resourceFiles).values(
        pulled.files.map((f) => ({ resourceId: resource.id, ...f }))
      );
      await tx
        .update(resources)
        .set({
          type: "CODE",
          url: null,
          content: null,
          runCommand: nextRunCommand,
          githubRepoUrl: pulled.repoUrl,
          githubBranch: pulled.branch,
          githubPath: pulled.targetPath,
          githubCommitSha: pulled.commitSha,
          githubPushedAt: new Date(pulled.pulledAt),
          updatedAt: new Date(),
        })
        .where(eq(resources.id, resource.id));
    });

    res.json(formatPullResult(resource.id, pulled, nextRunCommand));
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.post("/days/:dayId/pull-github", async (req, res, next) => {
  try {
    const data = parseBody(importGithubResourceSchema, req.body, res);
    if (!data) return;

    const existingDay = await db.query.days.findFirst({
      where: eq(days.id, req.params.dayId),
      with: { resources: { columns: { order: true } } },
    });
    if (!existingDay) return void res.status(404).json({ error: "Day not found" });

    const pulled = await pullFilesFromGithub(data);
    const derivedTitle =
      data.title || (pulled.targetPath ? pulled.targetPath.split("/").pop() || pulled.repo : pulled.repo);
    const nextOrder = existingDay.resources.length
      ? Math.max(...existingDay.resources.map((r) => r.order)) + 1
      : 1;
    const finalRunCommand = data.runCommand ?? pulled.suggestedRunCommand ?? null;

    const created = await db.transaction(async (tx) => {
      const [resource] = await tx
        .insert(resources)
        .values({
          dayId: existingDay.id,
          title: derivedTitle,
          description: data.description ?? null,
          type: "CODE",
          url: null,
          content: null,
          runCommand: finalRunCommand,
          githubRepoUrl: pulled.repoUrl,
          githubBranch: pulled.branch,
          githubPath: pulled.targetPath,
          githubCommitSha: pulled.commitSha,
          githubPushedAt: new Date(pulled.pulledAt),
          order: nextOrder,
          publishedAt:
            data.publishedAt !== undefined ? (data.publishedAt ? new Date(data.publishedAt) : null) : new Date(),
        })
        .returning();

      await tx.insert(resourceFiles).values(
        pulled.files.map((f) => ({ resourceId: resource.id, ...f }))
      );
      return resource;
    });

    res.status(201).json(formatPullResult(created.id, pulled, finalRunCommand));
  } catch (err) {
    next(err);
  }
});

adminResourcesRouter.delete("/resources/:id", async (req, res, next) => {
  try {
    const [deleted] = await db.delete(resources).where(eq(resources.id, req.params.id)).returning();
    if (!deleted) return void res.status(404).json({ error: "Resource not found" });
    res.json({ deleted: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
});
