import type { Request, Response } from "express";
import type { z, ZodTypeAny } from "zod";
import {
  PUBLISH_NOW,
  inferCodeLanguage,
  type PullFromGithubResultDTO,
  type ResourceFileInput,
} from "@repo/shared";
import { getPasswordFingerprint, readUnlockedDaysCookie } from "./dayPassword.js";
import type { PullFilesFromGithubResult } from "../services/githubPull.js";

/** Resolves a publishedAt input ("now", ISO string, or null) using the server clock for "now". */
export function resolvePublishedAt(
  value: string | null | undefined,
  now: Date = new Date()
): Date | null {
  if (!value) return null;
  if (value === PUBLISH_NOW) return now;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Validates req.body against a Zod schema; writes 400 and returns null on failure. */
export function parseBody<T extends ZodTypeAny>(
  schema: T,
  body: unknown,
  res: Response,
  errorMessage = "Validation failed"
): z.output<T> | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({
      error: errorMessage,
      details: parsed.error.flatten().fieldErrors,
    });
    return null;
  }
  return parsed.data;
}

export function parsePositiveInt(raw: unknown): number | null {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export function parseDayFilters(query: Request["query"]) {
  const dayId = typeof query.dayId === "string" && query.dayId.trim() ? query.dayId.trim() : null;
  const dayNumber = typeof query.day === "string" ? parsePositiveInt(query.day) : null;
  return { dayId, dayNumber };
}

/** Decodes day_unlocks cookie once per request and returns an O(1) checker. */
export function createDayUnlockChecker(req: Request) {
  let unlockedMap: Record<string, string> | null = null;
  return (day: { id: string; passwordHash: string | null }): boolean => {
    if (!day.passwordHash) return true;
    unlockedMap ??= readUnlockedDaysCookie(req);
    return unlockedMap[day.id] === getPasswordFingerprint(day.passwordHash);
  };
}

export function serializeResource<T extends { files?: Array<{ id: string }> }>(resource: T) {
  const { files, ...rest } = resource;
  return { ...rest, fileCount: Array.isArray(files) ? files.length : 0 };
}

export function buildResourceFileRows(resourceId: string, files: ResourceFileInput[]) {
  const deduped = new Map(files.map((f) => [f.path, f]));
  return Array.from(deduped.values()).map((f) => ({
    resourceId,
    path: f.path,
    content: f.content,
    language: f.language ?? inferCodeLanguage(f.path, null),
    sizeBytes: Buffer.byteLength(f.content, "utf-8"),
  }));
}

export function formatPullResult(
  resourceId: string,
  pulled: PullFilesFromGithubResult,
  runCommand: string | null
): PullFromGithubResultDTO {
  return {
    resourceId,
    repoUrl: pulled.repoUrl,
    owner: pulled.owner,
    repo: pulled.repo,
    branch: pulled.branch,
    targetPath: pulled.targetPath,
    folderUrl: pulled.folderUrl,
    commitSha: pulled.commitSha,
    commitUrl: pulled.commitUrl,
    filesPulled: pulled.files.length,
    skippedCount: pulled.skipped.length,
    skippedSample: pulled.skipped.slice(0, 10),
    runCommand,
    pulledAt: pulled.pulledAt,
  };
}

export function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

export function createAbortOnClose(res: Response): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", onClose);
  return {
    signal: controller.signal,
    cleanup: () => res.off("close", onClose),
  };
}
