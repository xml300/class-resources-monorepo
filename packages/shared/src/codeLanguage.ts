export const CODE_LANGUAGES = [
  "typescript", "javascript", "tsx", "jsx", "bash", "json", "sql",
  "dockerfile", "html", "css", "yaml", "markdown", "python", "diff", "plaintext",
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
  ts: "typescript", typescript: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", javascript: "javascript", mjs: "javascript", cjs: "javascript",
  tsx: "tsx", jsx: "jsx",
  sh: "bash", bash: "bash", shell: "bash", zsh: "bash", console: "bash",
  json: "json", jsonc: "json",
  sql: "sql", psql: "sql",
  docker: "dockerfile", dockerfile: "dockerfile",
  html: "html", htm: "html",
  css: "css",
  yml: "yaml", yaml: "yaml",
  md: "markdown", markdown: "markdown",
  py: "python", python: "python",
  diff: "diff", patch: "diff",
  txt: "plaintext", text: "plaintext", plaintext: "plaintext",
};

export function normalizeCodeLanguage(raw?: string | null): CodeLanguage | null {
  if (!raw) return null;
  return LANGUAGE_ALIAS_MAP[raw.trim().toLowerCase()] ?? null;
}

const MAX_SNIFF_CHARS = 8_192;

export function detectCodeLanguageFromContent(content?: string | null): CodeLanguage | null {
  if (!content) return null;
  const trimmed = content.trim();
  if (!trimmed) return null;

  // JSON check bounded to avoid parsing huge payloads synchronously
  if (
    trimmed.length <= 64_000 &&
    ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      // Not valid JSON; continue heuristics
    }
  }

  const sample = trimmed.length > MAX_SNIFF_CHARS ? trimmed.slice(0, MAX_SNIFF_CHARS) : trimmed;

  if (/^<!doctype\s+html\b|^<html\b|<\/(div|body|head|section|main|script)>/i.test(sample)) {
    return "html";
  }
  if (/^FROM\s+\S+/m.test(sample) && /^(RUN|WORKDIR|COPY|CMD|EXPOSE|ENV)\s+/m.test(sample)) {
    return "dockerfile";
  }
  if (/\b(CREATE\s+TABLE|ALTER\s+TABLE|INSERT\s+INTO|SELECT\s+.+\s+FROM|DELETE\s+FROM)\b/i.test(sample)) {
    return "sql";
  }
  if (
    /^\s*(def\s+\w+\s*\(.*\)\s*:|from\s+\w[\w.]*\s+import\s+|import\s+[a-zA-Z_][\w.]*(?:\s+as\s+\w+)?\s*$|(with|for)\s+.+:\s*$)/m.test(sample) ||
    /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(sample)
  ) {
    return "python";
  }
  if (
    /^#!\/(usr\/bin\/env\s+|bin\/)(ba)?sh\b/.test(sample) ||
    /^\s*(npm|npx|yarn|pnpm|curl|git|docker|mkdir|chmod)\s+/m.test(sample)
  ) {
    return "bash";
  }

  const hasJsx = /<[A-Z]\w*[\s/>]/.test(sample) && /return\s*\(?[\s\n]*</.test(sample);
  if (
    /\b(interface|type)\s+[A-Z]\w*\s*(=|\{)/.test(sample) ||
    /:\s*(string|number|boolean|void|unknown|never|Promise<|Request|Response|NextFunction)\b/.test(sample)
  ) {
    return hasJsx ? "tsx" : "typescript";
  }
  if (
    /\b(import\s+.+\s+from\s+['"]|require\s*\(|module\.exports\b|export\s+(default|const|let|function|async|class)\b|console\.\w+\(|const\s+\w+\s*=|let\s+\w+\s*=|async\s+function\b|=>\s*\{)/.test(sample)
  ) {
    return hasJsx ? "jsx" : "javascript";
  }
  if (/[.#]?[\w-]+\s*\{[^}]*:\s*[^;]+;/.test(sample)) {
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
  if (normalizedExplicit && normalizedExplicit !== "plaintext") return normalizedExplicit;

  if (filenameOrUrl) {
    const base = filenameOrUrl.split(/[?#]/)[0].split("/").pop()?.toLowerCase() ?? "";
    if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx !== -1 && LANGUAGE_ALIAS_MAP[base.slice(dotIdx + 1)]) {
      return LANGUAGE_ALIAS_MAP[base.slice(dotIdx + 1)];
    }
  }
  return detectCodeLanguageFromContent(content) ?? normalizedExplicit;
}
