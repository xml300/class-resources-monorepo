import { z } from "zod";

export const RESOURCE_TYPES = [
  "SLIDES",
  "VIDEO",
  "READING",
  "CODE",
  "ASSIGNMENT",
  "OTHER",
] as const;

export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const RESOURCE_TYPE_LABELS: Record<ResourceType, string> = {
  SLIDES: "Slides",
  VIDEO: "Video",
  READING: "Reading",
  CODE: "Code",
  ASSIGNMENT: "Assignment",
  OTHER: "Other",
};

export const resourceTypeSchema = z.enum(RESOURCE_TYPES);

export const PROJECT_DIFFICULTIES = [
  "BEGINNER",
  "INTERMEDIATE",
  "ADVANCED",
] as const;

export type ProjectDifficulty = (typeof PROJECT_DIFFICULTIES)[number];

export const PROJECT_DIFFICULTY_LABELS: Record<ProjectDifficulty, string> = {
  BEGINNER: "Beginner",
  INTERMEDIATE: "Intermediate",
  ADVANCED: "Advanced",
};

export const projectDifficultySchema = z.enum(PROJECT_DIFFICULTIES);

export const createDaySchema = z.object({
  dayNumber: z.coerce.number().int().min(1, "Day number must be at least 1"),
  title: z.string().trim().min(1, "Title is required").max(200),
  date: z.string().nullable().optional(),
  summary: z.string().trim().max(2000).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  password: z.string().max(200).nullable().optional(),
});

export const updateDaySchema = createDaySchema.partial();

export const unlockDaySchema = z.object({
  password: z.string().min(1, "Password is required").max(200),
});

export const CODE_LANGUAGES = [
  "typescript",
  "javascript",
  "tsx",
  "jsx",
  "bash",
  "json",
  "sql",
  "dockerfile",
  "html",
  "css",
  "yaml",
  "markdown",
  "python",
  "diff",
  "plaintext",
] as const;

export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export const CODE_LANGUAGE_LABELS: Record<CodeLanguage, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  tsx: "TSX",
  jsx: "JSX",
  bash: "Bash / Shell",
  json: "JSON",
  sql: "SQL",
  dockerfile: "Dockerfile",
  html: "HTML",
  css: "CSS",
  yaml: "YAML",
  markdown: "Markdown",
  python: "Python",
  diff: "Diff",
  plaintext: "Plain Text",
};

const LANGUAGE_ALIAS_MAP: Record<string, CodeLanguage> = {
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  tsx: "tsx",
  jsx: "jsx",
  sh: "bash",
  bash: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  json: "json",
  jsonc: "json",
  sql: "sql",
  psql: "sql",
  docker: "dockerfile",
  dockerfile: "dockerfile",
  html: "html",
  htm: "html",
  css: "css",
  yml: "yaml",
  yaml: "yaml",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  python: "python",
  diff: "diff",
  patch: "diff",
  txt: "plaintext",
  text: "plaintext",
  plaintext: "plaintext",
};

export function normalizeCodeLanguage(
  raw?: string | null
): CodeLanguage | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  return LANGUAGE_ALIAS_MAP[cleaned] ?? null;
}

export function detectCodeLanguageFromContent(
  content?: string | null
): CodeLanguage | null {
  if (!content) return null;
  const trimmed = content.trim();
  if (!trimmed) return null;

  // JSON
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      // Not valid JSON, continue heuristic checks
    }
  }

  // HTML
  if (/^<!doctype\s+html\b|^<html\b|<\/(div|body|head|section|main|script)>/i.test(trimmed)) {
    return "html";
  }

  // Dockerfile
  if (/^FROM\s+\S+/m.test(trimmed) && /^(RUN|WORKDIR|COPY|CMD|EXPOSE|ENV)\s+/m.test(trimmed)) {
    return "dockerfile";
  }

  // SQL
  if (
    /\b(CREATE\s+TABLE|ALTER\s+TABLE|INSERT\s+INTO|SELECT\s+.+\s+FROM|DELETE\s+FROM)\b/i.test(
      trimmed
    )
  ) {
    return "sql";
  }

  // Python
  if (
    /^\s*def\s+\w+\s*\(.*\)\s*:/m.test(trimmed) ||
    /^\s*from\s+\w[\w.]*\s+import\s+/m.test(trimmed) ||
    /^\s*import\s+[a-zA-Z_][\w.]*(?:\s+as\s+\w+)?\s*$/m.test(trimmed) ||
    /^\s*(with|for)\s+.+:\s*$/m.test(trimmed) ||
    /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed)
  ) {
    return "python";
  }

  // Bash / Shell
  if (
    /^#!\/(usr\/bin\/env\s+|bin\/)(ba)?sh\b/.test(trimmed) ||
    /^\s*(npm|npx|yarn|pnpm|curl|git|docker|mkdir|chmod)\s+/m.test(trimmed)
  ) {
    return "bash";
  }

  // TypeScript / TSX
  const hasJsx = /<[A-Z]\w*[\s/>]/.test(trimmed) && /return\s*\(?[\s\n]*</.test(trimmed);
  if (
    /\b(interface|type)\s+[A-Z]\w*\s*(=|\{)/.test(trimmed) ||
    /:\s*(string|number|boolean|void|unknown|never|Promise<|Request|Response|NextFunction)\b/.test(
      trimmed
    )
  ) {
    return hasJsx ? "tsx" : "typescript";
  }

  // JavaScript / JSX
  if (
    /\b(import\s+.+\s+from\s+['"]|require\s*\(|module\.exports\b|export\s+(default|const|let|function|async|class)\b|console\.\w+\(|const\s+\w+\s*=|let\s+\w+\s*=|async\s+function\b|=>\s*\{)/.test(
      trimmed
    )
  ) {
    return hasJsx ? "jsx" : "javascript";
  }

  // CSS
  if (/[.#]?[\w-]+\s*\{[^}]*:\s*[^;]+;/.test(trimmed)) {
    return "css";
  }

  return null;
}

export function inferCodeLanguage(
  filenameOrUrl?: string | null,
  explicitLanguage?: string | null,
  content?: string | null
): CodeLanguage | null {
  const normalizedExplicit = normalizeCodeLanguage(explicitLanguage);
  if (normalizedExplicit && normalizedExplicit !== "plaintext") {
    return normalizedExplicit;
  }
  if (filenameOrUrl) {
    const cleanPath = filenameOrUrl.split("?")[0].split("#")[0];
    const base = cleanPath.split("/").pop()?.toLowerCase() ?? "";
    if (base === "dockerfile" || base.startsWith("dockerfile.")) {
      return "dockerfile";
    }
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx !== -1) {
      const ext = base.slice(dotIdx + 1);
      if (LANGUAGE_ALIAS_MAP[ext]) {
        return LANGUAGE_ALIAS_MAP[ext];
      }
    }
  }

  return detectCodeLanguageFromContent(content) ?? normalizedExplicit;
}

export const resourceFileInputSchema = z.object({
  path: z
    .string()
    .trim()
    .min(1, "File path is required")
    .max(500)
    .refine(
      (p) =>
        !p.startsWith("/") &&
        !p.includes("\\") &&
        !p.split("/").some((seg) => seg === ".." || seg === "."),
      "Invalid relative file path"
    ),
  content: z.string().max(1_000_000),
  language: z
    .string()
    .trim()
    .max(50)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
});

export type ResourceFileInput = z.infer<typeof resourceFileInputSchema>;

export const uploadCodeFolderFilesSchema = z.object({
  files: z
    .array(resourceFileInputSchema)
    .min(1, "At least one file is required")
    .max(500, "Maximum 500 files per folder"),
  runCommand: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
});

export type UploadCodeFolderFilesInput = z.infer<
  typeof uploadCodeFolderFilesSchema
>;

export const pushResourceToGithubSchema = z.object({
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  branch: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  targetPath: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default(""),
  commitMessage: z
    .string()
    .trim()
    .max(300)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

export type PushResourceToGithubInput = z.infer<
  typeof pushResourceToGithubSchema
>;

export const pullResourceFromGithubSchema = z.object({
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  branch: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  targetPath: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default(""),
});

export type PullResourceFromGithubInput = z.infer<
  typeof pullResourceFromGithubSchema
>;

export const importGithubResourceSchema = z.object({
  title: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  description: z
    .string()
    .trim()
    .max(1000)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  branch: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  targetPath: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default(""),
  runCommand: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  publishedAt: z.string().nullable().optional(),
});

export type ImportGithubResourceInput = z.infer<
  typeof importGithubResourceSchema
>;

export const PR_REVIEW_EVENTS = [
  "APPROVE",
  "REQUEST_CHANGES",
  "COMMENT",
] as const;

export type PrReviewEvent = (typeof PR_REVIEW_EVENTS)[number];

export const submitPrReviewSchema = z.object({
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  event: z.enum(PR_REVIEW_EVENTS),
  body: z.string().trim().max(10000).optional().default(""),
});

export type SubmitPrReviewInput = z.infer<typeof submitPrReviewSchema>;

export const createPrCommentSchema = z.object({
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  body: z.string().trim().min(1, "Comment cannot be empty").max(10000),
});

export type CreatePrCommentInput = z.infer<typeof createPrCommentSchema>;

export const PR_MERGE_METHODS = ["squash", "merge", "rebase"] as const;
export type PrMergeMethod = (typeof PR_MERGE_METHODS)[number];

export const mergePrSchema = z.object({
  repoUrl: z
    .string()
    .trim()
    .min(1, "GitHub repository URL is required")
    .max(500),
  mergeMethod: z.enum(PR_MERGE_METHODS).optional().default("squash"),
  commitTitle: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  commitMessage: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

export type MergePrInput = z.infer<typeof mergePrSchema>;


const resourceFieldsSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  description: z.string().trim().max(1000).nullable().optional(),
  type: resourceTypeSchema.default("OTHER"),
  url: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  content: z
    .string()
    .max(100000)
    .nullable()
    .optional()
    .transform((val) => (val && val.trim().length > 0 ? val : null)),
  language: z
    .string()
    .trim()
    .max(50)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  filename: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  runCommand: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  githubRepoUrl: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  githubBranch: z
    .string()
    .trim()
    .max(100)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  githubPath: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
  files: z
    .array(resourceFileInputSchema)
    .max(500, "Maximum 500 files per folder")
    .optional(),
  order: z.coerce.number().int().min(0).optional().default(0),
  publishedAt: z.string().nullable().optional(),
});

export const createResourceSchema = resourceFieldsSchema.superRefine(
  (data, ctx) => {
    const hasFiles = Array.isArray(data.files) && data.files.length > 0;
    if (!data.url && !data.content && !hasFiles) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["url"],
        message: "URL, uploaded file, pasted code, or code folder is required",
      });
    }
  }
);

export const updateResourceSchema = resourceFieldsSchema.partial();

export const miniProjectMilestoneSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1, "Milestone title is required").max(300),
  description: z.string().trim().max(1000).nullable().optional(),
});

export type MiniProjectMilestone = z.infer<typeof miniProjectMilestoneSchema>;

export const createMiniProjectSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  summary: z.string().trim().max(1000).nullable().optional(),
  instructions: z.string().max(20000).nullable().optional(),
  milestones: z.array(miniProjectMilestoneSchema).optional().default([]),
  starterRepoUrl: z.string().trim().max(2000).nullable().optional(),
  demoUrl: z.string().trim().max(2000).nullable().optional(),
  specUrl: z.string().trim().max(2000).nullable().optional(),
  solutionUrl: z.string().trim().max(2000).nullable().optional(),
  attachmentUrl: z.string().trim().max(2000).nullable().optional(),
  dayId: z.string().uuid().nullable().optional(),
  difficulty: projectDifficultySchema.default("INTERMEDIATE"),
  estimatedMinutes: z.coerce
    .number()
    .int()
    .min(5)
    .max(10000)
    .nullable()
    .optional(),
  tags: z.array(z.string().trim().min(1).max(50)).optional().default([]),
  dueDate: z.string().nullable().optional(),
  order: z.coerce.number().int().min(0).optional().default(0),
  publishedAt: z.string().nullable().optional(),
});

export const updateMiniProjectSchema = createMiniProjectSchema.partial();

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required"),
});

export type CreateDayInput = z.infer<typeof createDaySchema>;
export type UpdateDayInput = z.infer<typeof updateDaySchema>;
export type UnlockDayInput = z.infer<typeof unlockDaySchema>;
export type CreateResourceInput = z.infer<typeof createResourceSchema>;
export type UpdateResourceInput = z.infer<typeof updateResourceSchema>;
export type CreateMiniProjectInput = z.infer<typeof createMiniProjectSchema>;
export type UpdateMiniProjectInput = z.infer<typeof updateMiniProjectSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export interface ResourceFileDTO {
  id: string;
  resourceId: string;
  path: string;
  content: string;
  language: string | null;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export interface PushToGithubResultDTO {
  repoUrl: string;
  owner: string;
  repo: string;
  branch: string;
  targetPath: string;
  folderUrl: string;
  commitSha: string;
  commitUrl: string;
  filesPushed: number;
  pushedAt: string;
}

export interface GithubStatusDTO {
  configured: boolean;
  defaultRepoUrl: string | null;
  defaultBranch: string;
}

export interface PullFromGithubResultDTO {
  resourceId?: string;
  repoUrl: string;
  owner: string;
  repo: string;
  branch: string;
  targetPath: string;
  folderUrl: string;
  commitSha: string;
  commitUrl: string;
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


export interface ResourceDTO {
  id: string;
  dayId: string;
  title: string;
  description: string | null;
  type: ResourceType;
  url: string | null;
  content: string | null;
  language: string | null;
  filename: string | null;
  runCommand?: string | null;
  githubRepoUrl?: string | null;
  githubBranch?: string | null;
  githubPath?: string | null;
  githubCommitSha?: string | null;
  githubPushedAt?: string | null;
  fileCount?: number;
  files?: ResourceFileDTO[];
  order: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceDaySummaryDTO {
  id: string;
  dayNumber: number;
  title: string;
}

export interface ResourceWithDayDTO extends ResourceDTO {
  day: ResourceDaySummaryDTO;
}

export interface DayDTO {
  id: string;
  dayNumber: number;
  title: string;
  date: string | null;
  summary: string | null;
  hasPassword: boolean;
  isLocked: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DayWithResourcesDTO extends DayDTO {
  resources: ResourceDTO[];
}

export interface MiniProjectDaySummaryDTO {
  id: string;
  dayNumber: number;
  title: string;
}

export interface MiniProjectDTO {
  id: string;
  title: string;
  summary: string | null;
  instructions: string | null;
  milestones: MiniProjectMilestone[];
  starterRepoUrl: string | null;
  demoUrl: string | null;
  specUrl: string | null;
  solutionUrl: string | null;
  attachmentUrl: string | null;
  dayId: string | null;
  day?: MiniProjectDaySummaryDTO | null;
  difficulty: ProjectDifficulty;
  estimatedMinutes: number | null;
  tags: string[];
  dueDate: string | null;
  order: number;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PublishStatus = "published" | "scheduled" | "draft";

export function getPublishStatus(
  publishedAt: string | null | undefined,
  now: Date = new Date()
): PublishStatus {
  if (!publishedAt) return "draft";
  const ts = new Date(publishedAt).getTime();
  if (Number.isNaN(ts)) return "draft";
  return ts <= now.getTime() ? "published" : "scheduled";
}

// ---------------------------------------------------------------------------
// Google Slides URL Helpers
// ---------------------------------------------------------------------------

export function extractGoogleSlidesId(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (/^[a-zA-Z0-9_-]{16,128}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      !parsed.hostname.endsWith("docs.google.com") &&
      !parsed.hostname.endsWith("slides.google.com") &&
      !parsed.hostname.endsWith("drive.google.com")
    ) {
      return null;
    }
    const presentationMatch = /\/presentation\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/.exec(
      parsed.pathname
    );
    if (presentationMatch) return presentationMatch[1];
    return null;
  } catch {
    return null;
  }
}

export function isGoogleSlidesUrl(rawUrl: string | null | undefined): boolean {
  return extractGoogleSlidesId(rawUrl) !== null;
}

export function buildGoogleSlidesEmbedUrl(presentationId: string): string {
  return `https://docs.google.com/presentation/d/${encodeURIComponent(
    presentationId
  )}/embed?start=false&loop=false&delayms=60000`;
}

export function buildGoogleSlidesViewUrl(presentationId: string): string {
  return `https://docs.google.com/presentation/d/${encodeURIComponent(
    presentationId
  )}/present`;
}

// ---------------------------------------------------------------------------
// WebRTC Remote Control Protocol & Signaling Schemas
// ---------------------------------------------------------------------------

export const remoteCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("navigate"),
    path: z.string().min(1).max(500),
  }),
  z.object({
    type: z.literal("set_day"),
    dayNumber: z.number().int().min(1).optional(),
    direction: z.enum(["prev", "next"]).optional(),
  }),
  z.object({
    type: z.literal("history"),
    action: z.enum(["back", "forward", "reload"]),
  }),
  z.object({
    type: z.literal("jump_section"),
    section: z.enum(["challenges", "code", "projects", "resources", "top"]),
  }),
  z.object({
    type: z.literal("scroll"),
    direction: z.enum(["up", "down", "top", "bottom"]),
    amount: z.number().int().min(50).max(2000).optional(),
  }),
  z.object({
    type: z.literal("zoom"),
    action: z.enum(["in", "out", "reset"]),
  }),
  z.object({
    type: z.literal("toggle_sidebar"),
  }),
  z.object({
    type: z.literal("banner"),
    message: z.string().max(240).nullable(),
    tone: z.enum(["info", "highlight", "warning"]).optional(),
  }),
  z.object({
    type: z.literal("slides_next"),
  }),
  z.object({
    type: z.literal("slides_prev"),
  }),
  z.object({
    type: z.literal("slides_goto"),
    slide: z.number().int().min(1),
  }),
  z.object({
    type: z.literal("slides_first"),
  }),
  z.object({
    type: z.literal("slides_last"),
  }),
  z.object({
    type: z.literal("slides_blackout"),
    enabled: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("slides_fullscreen"),
  }),
  z.object({
    type: z.literal("slides_load_url"),
    url: z.string().min(1).max(1000),
    title: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal("slides_pointer"),
    x: z.number().min(0).max(1).nullable(),
    y: z.number().min(0).max(1).nullable(),
  }),
  z.object({
    type: z.literal("editor_select_project"),
    projectId: z.string().min(1).max(200),
  }),
  z.object({
    type: z.literal("editor_open_file"),
    path: z.string().min(1).max(500),
  }),
  z.object({
    type: z.literal("editor_run"),
  }),
  z.object({
    type: z.literal("editor_stop"),
  }),
  z.object({
    type: z.literal("editor_clear_console"),
  }),
  z.object({
    type: z.literal("editor_set_tab"),
    tab: z.enum(["instructions", "console", "preview", "api"]),
  }),
  z.object({
    type: z.literal("editor_ai_prompt"),
    prompt: z.string().trim().min(1).max(4000),
    mode: z.enum(["insert", "replace"]).optional(),
    wpm: z.number().int().min(30).max(400).optional(),
  }),
  z.object({
    type: z.literal("editor_ai_pause"),
  }),
  z.object({
    type: z.literal("editor_ai_resume"),
  }),
  z.object({
    type: z.literal("editor_ai_stop"),
  }),
  z.object({
    type: z.literal("editor_ai_finish"),
  }),
  z.object({
    type: z.literal("editor_create_file"),
    path: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal("editor_create_folder"),
    path: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal("editor_run_command"),
    command: z.string().trim().min(1).max(500),
  }),
  z.object({
    type: z.literal("editor_agent_chat"),
    message: z.string().trim().min(1).max(4000),
    liveType: z.boolean().optional(),
    wpm: z.number().int().min(30).max(400).optional(),
  }),
  z.object({
    type: z.literal("editor_agent_clear"),
  }),
  z.object({
    type: z.literal("editor_agent_stop"),
  }),
  z.object({
    type: z.literal("request_state"),
  }),
]);

export type RemoteCommand = z.infer<typeof remoteCommandSchema>;

export const aiStreamRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  mode: z.enum(["insert", "replace"]).default("insert"),
  activeFilePath: z.string().max(500).optional(),
  prefix: z.string().max(50000).default(""),
  suffix: z.string().max(50000).default(""),
  workspaceFiles: z.array(z.string().max(500)).max(200).default([]),
});

export type AiStreamRequestInput = z.infer<typeof aiStreamRequestSchema>;

export const aiAgentTurnRequestSchema = z.object({
  contents: z
    .array(
      z.object({
        role: z.enum(["user", "model"]),
        parts: z.array(z.record(z.unknown())).min(1).max(50),
      })
    )
    .min(1)
    .max(80),
  workspaceFiles: z.array(z.string().max(500)).max(250).default([]),
  workspaceFolders: z.array(z.string().max(500)).max(250).default([]),
  activeFile: z.string().max(500).nullable().optional(),
  projectTitle: z.string().max(200).nullable().optional(),
});

export type AiAgentTurnRequestInput = z.infer<typeof aiAgentTurnRequestSchema>;

export interface AiAgentToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface AiAgentTurnResponse {
  text: string;
  toolCalls: AiAgentToolCall[];
  modelContent: {
    role: "model";
    parts: Array<Record<string, unknown>>;
  };
}

export interface RemoteSlideState {
  active: boolean;
  presentationId: string | null;
  title: string;
  currentSlide: number;
  totalSlides: number;
  blackout: boolean;
  mode: "pdf" | "embed";
}

export interface RemoteEditorAiState {
  status: "idle" | "streaming" | "paused" | "error";
  wpm: number;
  error: string | null;
}

export interface RemoteAgentToolStep {
  id: string;
  tool: string;
  label: string;
  status: "running" | "done" | "error";
  detail?: string;
}

export interface RemoteAgentMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps?: RemoteAgentToolStep[];
  timestamp: number;
}

export interface RemoteEditorAgentState {
  status: "idle" | "thinking" | "executing" | "typing" | "paused" | "error";
  liveType: boolean;
  wpm: number;
  activeStep: string | null;
  error: string | null;
  messages: RemoteAgentMessage[];
}

export interface RemoteEditorState {
  active: boolean;
  projectId: string | null;
  projectTitle: string | null;
  projects: Array<{ id: string; title: string }>;
  files: string[];
  activeFile: string | null;
  phase: string;
  rightTab: string;
  ai?: RemoteEditorAiState;
  agent?: RemoteEditorAgentState;
}

export interface RemoteStateSnapshot {
  type: "state_snapshot";
  pathname: string;
  title?: string;
  zoomPercent: number;
  banner: { message: string; tone: "info" | "highlight" | "warning" } | null;
  activeDayNumber: number | null;
  days: Array<{ id: string; dayNumber: number; title: string; isLocked: boolean }>;
  dayResources: Array<{
    id: string;
    title: string;
    type: ResourceType;
    isSlides: boolean;
    url?: string | null;
  }>;
  slides: RemoteSlideState;
  editor: RemoteEditorState;
  updatedAt?: number;
}

export interface RemoteAgentMessagePatch {
  mode: "replace" | "upsert";
  messages: RemoteAgentMessage[];
}

export interface RemoteEditorAgentPatch {
  status?: RemoteEditorAgentState["status"];
  liveType?: boolean;
  wpm?: number;
  activeStep?: string | null;
  error?: string | null;
  messagesPatch?: RemoteAgentMessagePatch;
}

export interface RemoteEditorPatch {
  active?: boolean;
  projectId?: string | null;
  projectTitle?: string | null;
  projects?: Array<{ id: string; title: string }>;
  files?: string[];
  activeFile?: string | null;
  phase?: string;
  rightTab?: string;
  ai?: RemoteEditorAiState;
  agent?: RemoteEditorAgentPatch;
}

export interface RemoteStatePatch {
  type: "state_patch";
  pathname?: string;
  title?: string;
  zoomPercent?: number;
  banner?: RemoteStateSnapshot["banner"];
  activeDayNumber?: number | null;
  days?: RemoteStateSnapshot["days"];
  dayResources?: RemoteStateSnapshot["dayResources"];
  slides?: Partial<RemoteSlideState>;
  editor?: RemoteEditorPatch;
}

export type RemoteHostMessage =
  | RemoteStateSnapshot
  | RemoteStatePatch
  | { type: "room_closed" };

function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffAgentMessages(
  prev: RemoteAgentMessage[],
  next: RemoteAgentMessage[]
): RemoteAgentMessagePatch | undefined {
  if (prev === next) return undefined;
  if (next.length === 0) {
    return prev.length === 0 ? undefined : { mode: "replace", messages: [] };
  }
  if (next.length < prev.length) {
    return { mode: "replace", messages: next };
  }
  for (let i = 0; i < prev.length; i++) {
    if (prev[i].id !== next[i].id) {
      return { mode: "replace", messages: next };
    }
  }
  const changed: RemoteAgentMessage[] = [];
  for (let i = 0; i < next.length; i++) {
    if (i >= prev.length || !jsonEqual(prev[i], next[i])) {
      changed.push(next[i]);
    }
  }
  if (changed.length === 0) return undefined;
  return { mode: "upsert", messages: changed };
}

export function diffRemoteState(
  prev: RemoteStateSnapshot,
  next: RemoteStateSnapshot
): RemoteStatePatch | null {
  const patch: RemoteStatePatch = { type: "state_patch" };
  let hasChanges = false;

  if (prev.pathname !== next.pathname) {
    patch.pathname = next.pathname;
    hasChanges = true;
  }
  if (prev.title !== next.title && next.title !== undefined) {
    patch.title = next.title;
    hasChanges = true;
  }
  if (prev.zoomPercent !== next.zoomPercent) {
    patch.zoomPercent = next.zoomPercent;
    hasChanges = true;
  }
  if (!jsonEqual(prev.banner, next.banner)) {
    patch.banner = next.banner;
    hasChanges = true;
  }
  if (prev.activeDayNumber !== next.activeDayNumber) {
    patch.activeDayNumber = next.activeDayNumber;
    hasChanges = true;
  }
  if (!jsonEqual(prev.days, next.days)) {
    patch.days = next.days;
    hasChanges = true;
  }
  if (!jsonEqual(prev.dayResources, next.dayResources)) {
    patch.dayResources = next.dayResources;
    hasChanges = true;
  }

  // Diff slides
  const slidesPatch: Partial<RemoteSlideState> = {};
  let slidesChanged = false;
  (
    [
      "active",
      "presentationId",
      "title",
      "currentSlide",
      "totalSlides",
      "blackout",
      "mode",
    ] as const
  ).forEach((key) => {
    if (prev.slides[key] !== next.slides[key]) {
      (slidesPatch as Record<string, unknown>)[key] = next.slides[key];
      slidesChanged = true;
    }
  });
  if (slidesChanged) {
    patch.slides = slidesPatch;
    hasChanges = true;
  }

  // Diff editor
  const editorPatch: RemoteEditorPatch = {};
  let editorChanged = false;
  (
    [
      "active",
      "projectId",
      "projectTitle",
      "activeFile",
      "phase",
      "rightTab",
    ] as const
  ).forEach((key) => {
    if (prev.editor[key] !== next.editor[key]) {
      (editorPatch as Record<string, unknown>)[key] = next.editor[key];
      editorChanged = true;
    }
  });
  if (!jsonEqual(prev.editor.projects, next.editor.projects)) {
    editorPatch.projects = next.editor.projects;
    editorChanged = true;
  }
  if (!jsonEqual(prev.editor.files, next.editor.files)) {
    editorPatch.files = next.editor.files;
    editorChanged = true;
  }
  if (!jsonEqual(prev.editor.ai, next.editor.ai) && next.editor.ai) {
    editorPatch.ai = next.editor.ai;
    editorChanged = true;
  }

  // Diff editor.agent
  if (next.editor.agent) {
    const prevAgent = prev.editor.agent;
    const nextAgent = next.editor.agent;
    const agentPatch: RemoteEditorAgentPatch = {};
    let agentChanged = false;

    if (!prevAgent || prevAgent.status !== nextAgent.status) {
      agentPatch.status = nextAgent.status;
      agentChanged = true;
    }
    if (!prevAgent || prevAgent.liveType !== nextAgent.liveType) {
      agentPatch.liveType = nextAgent.liveType;
      agentChanged = true;
    }
    if (!prevAgent || prevAgent.wpm !== nextAgent.wpm) {
      agentPatch.wpm = nextAgent.wpm;
      agentChanged = true;
    }
    if (!prevAgent || prevAgent.activeStep !== nextAgent.activeStep) {
      agentPatch.activeStep = nextAgent.activeStep;
      agentChanged = true;
    }
    if (!prevAgent || prevAgent.error !== nextAgent.error) {
      agentPatch.error = nextAgent.error;
      agentChanged = true;
    }

    const msgPatch = diffAgentMessages(
      prevAgent?.messages ?? [],
      nextAgent.messages
    );
    if (msgPatch) {
      agentPatch.messagesPatch = msgPatch;
      agentChanged = true;
    }

    if (agentChanged) {
      editorPatch.agent = agentPatch;
      editorChanged = true;
    }
  }

  if (editorChanged) {
    patch.editor = editorPatch;
    hasChanges = true;
  }

  return hasChanges ? patch : null;
}

export function applyRemoteStatePatch(
  prev: RemoteStateSnapshot,
  patch: RemoteStatePatch
): RemoteStateSnapshot {
  let nextEditor = prev.editor;
  if (patch.editor) {
    let nextAgent = prev.editor.agent;
    if (patch.editor.agent) {
      const baseAgent: RemoteEditorAgentState = prev.editor.agent ?? {
        status: "idle",
        liveType: true,
        wpm: 200,
        activeStep: null,
        error: null,
        messages: [],
      };
      let nextMessages = baseAgent.messages;
      const mp = patch.editor.agent.messagesPatch;
      if (mp) {
        if (mp.mode === "replace") {
          nextMessages = mp.messages;
        } else {
          const updated = [...baseAgent.messages];
          const indexById = new Map<string, number>();
          for (let i = 0; i < updated.length; i++) {
            indexById.set(updated[i].id, i);
          }
          for (const msg of mp.messages) {
            const idx = indexById.get(msg.id);
            if (idx !== undefined) {
              updated[idx] = msg;
            } else {
              indexById.set(msg.id, updated.length);
              updated.push(msg);
            }
          }
          nextMessages = updated;
        }
      }
      nextAgent = {
        status: patch.editor.agent.status ?? baseAgent.status,
        liveType: patch.editor.agent.liveType ?? baseAgent.liveType,
        wpm: patch.editor.agent.wpm ?? baseAgent.wpm,
        activeStep:
          patch.editor.agent.activeStep !== undefined
            ? patch.editor.agent.activeStep
            : baseAgent.activeStep,
        error:
          patch.editor.agent.error !== undefined
            ? patch.editor.agent.error
            : baseAgent.error,
        messages: nextMessages,
      };
    }

    const { agent: _agentPatch, ...restEditorPatch } = patch.editor;
    nextEditor = {
      ...prev.editor,
      ...restEditorPatch,
      ...(nextAgent ? { agent: nextAgent } : {}),
    };
  }

  return {
    ...prev,
    ...(patch.pathname !== undefined ? { pathname: patch.pathname } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.zoomPercent !== undefined
      ? { zoomPercent: patch.zoomPercent }
      : {}),
    ...(patch.banner !== undefined ? { banner: patch.banner } : {}),
    ...(patch.activeDayNumber !== undefined
      ? { activeDayNumber: patch.activeDayNumber }
      : {}),
    ...(patch.days !== undefined ? { days: patch.days } : {}),
    ...(patch.dayResources !== undefined
      ? { dayResources: patch.dayResources }
      : {}),
    slides: patch.slides ? { ...prev.slides, ...patch.slides } : prev.slides,
    editor: nextEditor,
  };
}

export const webrtcSignalPayloadSchema = z.object({
  sender: z.enum(["host", "client"]),
  clientId: z.string().min(1).max(100),
  hostToken: z.string().min(1).max(200).optional(),
  kind: z.enum([
    "offer",
    "answer",
    "ice-candidate",
    "ice-candidates",
    "client-join",
    "client-leave",
  ]),
  payload: z.unknown().optional(),
});

export type WebRtcSignalPayload = z.infer<typeof webrtcSignalPayloadSchema>;



