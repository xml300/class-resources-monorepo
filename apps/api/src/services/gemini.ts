import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionDeclaration,
} from "@google/genai";
import type {
  AiAgentToolCall,
  AiAgentTurnRequestInput,
  AiAgentTurnResponse,
  AiStreamRequestInput,
} from "@repo/shared";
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

const AGENT_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "list_files",
    description:
      "List all file paths and folders currently in the project workspace.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "read_file",
    description: "Read the full text contents of a file in the workspace.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative workspace file path, e.g. index.js or src/routes/todos.js",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "create_folder",
    description: "Create a folder in the project workspace.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative folder path, e.g. src/routes",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "create_file",
    description:
      "Create a new file (or overwrite an existing file) with raw file content. Do NOT wrap content in markdown code fences.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative file path, e.g. routes/todos.js",
        },
        content: {
          type: Type.STRING,
          description: "Complete raw file content without markdown fences.",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Edit an existing file by replacing an exact substring (`search`) with `replace`. Prefer small, targeted search/replace edits so live-typing only animates the changed block. Leave `search` empty only if replacing the entire file. Never wrap `replace` in markdown fences.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative file path to edit.",
        },
        search: {
          type: Type.STRING,
          description:
            "Exact existing substring in the file to replace. Include enough surrounding lines to be unique. Omit or pass empty string to replace the full file.",
        },
        replace: {
          type: Type.STRING,
          description: "New raw replacement code (no markdown fences).",
        },
      },
      required: ["path", "replace"],
    },
  },
  {
    name: "delete_path",
    description: "Delete a file or folder from the workspace.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative file or folder path to delete.",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "run_command",
    description:
      "Run a shell command in the browser WebContainer terminal (e.g. `npm install express`, `node index.js`, `npm test`) and return its exit code and console output.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: {
          type: Type.STRING,
          description: "Command to execute in the project root.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "open_file",
    description: "Focus an existing file tab in the host editor.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: {
          type: Type.STRING,
          description: "Relative file path to open.",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "set_tab",
    description: "Switch the host editor bottom/output tab.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        tab: {
          type: Type.STRING,
          description: "One of: console, preview, api",
        },
      },
      required: ["tab"],
    },
  },
];

function buildAgentSystemInstruction(input: AiAgentTurnRequestInput): string {
  const styleDoc = loadStyleDocument();
  const filesSummary =
    input.workspaceFiles.length > 0
      ? input.workspaceFiles.join(", ")
      : "(no files yet)";
  const foldersSummary =
    input.workspaceFolders.length > 0
      ? input.workspaceFolders.join(", ")
      : "(none)";

  return [
    "You are an autonomous live-coding agent controlling an in-browser Node.js / web IDE during a live class.",
    "The instructor chats with you from their phone while students watch the IDE on a projector.",
    "",
    "Workspace snapshot:",
    `- Project: ${input.projectTitle || "Sandbox Project"}`,
    `- Active file: ${input.activeFile || "(none)"}`,
    `- Files: ${filesSummary}`,
    `- Folders: ${foldersSummary}`,
    "",
    "Agent rules:",
    "1. Always call `read_file` before editing an existing file so your `search` text matches verbatim.",
    "2. Prefer targeted `edit_file(path, search, replace)` over rewriting entire files — edits animate live on screen at 200 WPM.",
    "3. Never include markdown code fences (```) in `create_file.content` or `edit_file.replace`.",
    "4. If the user asks to install packages or run/test code, call `run_command`. If a command fails, inspect the error and fix it.",
    "5. Keep your final text response ultra-concise (1-3 short sentences) since it is read on a phone screen.",
    "",
    "Code style guidelines:",
    styleDoc,
  ].join("\n");
}

export async function runAgentTurn(
  input: AiAgentTurnRequestInput,
  abortSignal?: AbortSignal
): Promise<AiAgentTurnResponse> {
  const apiKey = env.GEMINI_API_KEY.trim();
  if (!apiKey) {
    throw new GeminiConfigError(
      "GEMINI_API_KEY is not configured on the server."
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: env.GEMINI_MODEL.trim() || "gemini-3.5-flash-lite",
    contents: input.contents as unknown as Content[],
    config: {
      systemInstruction: buildAgentSystemInstruction(input),
      tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
      temperature: 0.2,
      maxOutputTokens: 4096,
      abortSignal,
    },
  });

  const candidateContent = response.candidates?.[0]?.content;
  const rawParts = (candidateContent?.parts ?? []) as Array<
    Record<string, unknown>
  >;

  const toolCalls: AiAgentToolCall[] = [];
  let text = "";

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (typeof part.text === "string" && !part.thought) {
      text += part.text;
    }
    if (part.functionCall && typeof part.functionCall === "object") {
      const fc = part.functionCall as {
        id?: string;
        name?: string;
        args?: Record<string, unknown>;
      };
      if (fc.name) {
        toolCalls.push({
          id: fc.id || `call-${Date.now()}-${i}`,
          name: fc.name,
          args: fc.args && typeof fc.args === "object" ? fc.args : {},
        });
      }
    }
  }

  const modelContent = {
    role: "model" as const,
    parts:
      rawParts.length > 0
        ? rawParts
        : text
          ? [{ text }]
          : [{ text: "Done." }],
  };

  return {
    text: text.trim(),
    toolCalls,
    modelContent,
  };
}
