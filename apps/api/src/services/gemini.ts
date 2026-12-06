import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";
import type { AiStreamRequestInput } from "@repo/shared";
import { env } from "../env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STYLE_DOC_PATH = path.resolve(
  __dirname,
  "../../prompts/code-style.md"
);

let cachedStylePath = "";
let cachedStyleMtime = -1;
let cachedStyleContent = "";

export function loadStyleDocument(): string {
  const targetPath = env.AI_STYLE_DOC_PATH.trim()
    ? path.resolve(env.AI_STYLE_DOC_PATH.trim())
    : DEFAULT_STYLE_DOC_PATH;

  try {
    const stat = fs.statSync(targetPath);
    if (targetPath === cachedStylePath && stat.mtimeMs === cachedStyleMtime) {
      return cachedStyleContent;
    }
    const content = fs.readFileSync(targetPath, "utf8");
    cachedStylePath = targetPath;
    cachedStyleMtime = stat.mtimeMs;
    cachedStyleContent = content;
    return content;
  } catch {
    return "Output raw code only. No markdown fences or prose. Write only the minimal code requested.";
  }
}

export class GeminiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiConfigError";
  }
}

function buildUserPrompt(input: AiStreamRequestInput): string {
  const fileLabel = input.activeFilePath || "untitled";
  const filesList =
    input.workspaceFiles.length > 0
      ? `Workspace files: ${input.workspaceFiles.join(", ")}`
      : "";

  if (input.mode === "replace") {
    const existing = `${input.prefix}${input.suffix}`;
    return [
      `Mode: REPLACE full file`,
      `Active file: ${fileLabel}`,
      filesList,
      "",
      "Current file content:",
      existing || "(empty file)",
      "",
      `Task: ${input.prompt}`,
      "",
      "Return ONLY the complete updated raw file content. No markdown fences, no commentary.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    `Mode: INSERT at cursor`,
    `Active file: ${fileLabel}`,
    filesList,
    "",
    "Code BEFORE cursor:",
    input.prefix || "(start of file)",
    "",
    "Code AFTER cursor:",
    input.suffix || "(end of file)",
    "",
    `Task: ${input.prompt}`,
    "",
    "Return ONLY the raw code to insert at the cursor. Do not repeat code that is already before or after the cursor. No markdown fences, no commentary.",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function* streamStyledCode(
  input: AiStreamRequestInput,
  abortSignal?: AbortSignal
): AsyncGenerator<string> {
  const apiKey = env.GEMINI_API_KEY.trim();
  if (!apiKey) {
    throw new GeminiConfigError(
      "GEMINI_API_KEY is not configured on the server."
    );
  }

  const styleDoc = loadStyleDocument();
  const ai = new GoogleGenAI({ apiKey });

  const stream = await ai.models.generateContentStream({
    model: env.GEMINI_MODEL.trim() || "gemini-3.5-flash-lite",
    contents: buildUserPrompt(input),
    config: {
      systemInstruction: styleDoc,
      temperature: 0.2,
      maxOutputTokens: 2048,
      abortSignal,
    },
  });

  for await (const chunk of stream) {
    if (abortSignal?.aborted) break;
    const text = chunk.text;
    if (text) {
      yield text;
    }
  }
}
