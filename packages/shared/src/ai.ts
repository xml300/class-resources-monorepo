import { z } from "zod";

export const aiStreamRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  mode: z.enum(["insert", "replace"]).default("insert"),
  activeFilePath: z.string().max(500).optional(),
  prefix: z.string().max(50_000).default(""),
  suffix: z.string().max(50_000).default(""),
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
