import type { CodeLanguage, ResourceFileDTO, ResourceWithDayDTO } from "@repo/shared";
import { slugifyFolderName } from "./folderUpload";

const DEFAULT_FILENAMES: Record<CodeLanguage, string> = {
  typescript: "index.ts",
  javascript: "index.js",
  tsx: "App.tsx",
  jsx: "App.jsx",
  bash: "script.sh",
  json: "data.json",
  sql: "query.sql",
  dockerfile: "Dockerfile",
  html: "index.html",
  css: "styles.css",
  yaml: "config.yml",
  markdown: "README.md",
  python: "main.py",
  diff: "changes.diff",
  plaintext: "snippet.txt",
};

const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console",
  "constants", "crypto", "dgram", "diagnostics_channel", "dns", "domain",
  "events", "fs", "http", "http2", "https", "inspector", "module", "net",
  "os", "path", "perf_hooks", "process", "punycode", "querystring", "readline",
  "repl", "stream", "string_decoder", "sys", "test", "timers", "tls",
  "trace_events", "tty", "url", "util", "v8", "vm", "wasi", "worker_threads",
  "zlib",
]);

function normalizePackageName(specifier: string): string | null {
  const s = specifier.trim();
  if (!s || s.startsWith(".") || s.startsWith("/") || s.startsWith("node:") || s.startsWith("http:") || s.startsWith("https:")) {
    return null;
  }
  const pkg = s.startsWith("@")
    ? s.split("/").slice(0, 2).join("/")
    : s.split("/")[0];
  if (!pkg || NODE_BUILTINS.has(pkg)) return null;
  return pkg;
}

/** Extract bare third-party npm package names referenced via ESM import or CommonJS require. */
export function detectImportedPackages(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /(?:^|\n)\s*export\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) {
      const pkg = normalizePackageName(match[1]);
      if (pkg) found.add(pkg);
    }
  }

  return Array.from(found).sort();
}

function usesEsmSyntax(code: string): boolean {
  return /(?:^|\n)\s*(?:import\s+(?:[\w*{]|["'])|export\s+(?:default|const|let|var|function|async|class|type|interface|\{|\*))/m.test(
    code
  );
}

/**
 * Wraps a single-file pasted or fetched code resource into workspace files
 * so it can run inside CodeFolderWorkspace (Console, Live Preview, API Explorer).
 */
export function buildSingleFileWorkspace(
  resource: ResourceWithDayDTO,
  code: string,
  inferredFilename: string | null,
  language: CodeLanguage | null
): ResourceFileDTO[] {
  const lang = language ?? "plaintext";
  const filename = inferredFilename?.trim() || DEFAULT_FILENAMES[lang] || "snippet.txt";
  const nowIso = resource.updatedAt || resource.createdAt || new Date().toISOString();

  const mainFile: ResourceFileDTO = {
    id: `${resource.id}:main`,
    resourceId: resource.id,
    path: filename,
    content: code,
    language: lang,
    sizeBytes: new TextEncoder().encode(code).length,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const isTs = lang === "typescript" || lang === "tsx" || /\.(ts|tsx|mts|cts)$/i.test(filename);
  const isJs = lang === "javascript" || lang === "jsx" || /\.(js|jsx|mjs|cjs)$/i.test(filename);
  if (!isTs && !isJs) return [mainFile];

  const deps = detectImportedPackages(code);
  const isEsm = usesEsmSyntax(code);

  // Plain JS with no npm deps and no ESM doesn't need a package.json (runs instantly via `node <file>`)
  if (!isTs && !isEsm && deps.length === 0) {
    return [mainFile];
  }

  const dependencies: Record<string, string> = {};
  for (const pkg of deps) {
    dependencies[pkg] = "latest";
  }

  const pkgJsonObj: Record<string, unknown> = {
    name: slugifyFolderName(resource.title) || "code-snippet",
    private: true,
    ...(isEsm ? { type: "module" } : {}),
    scripts: {
      start: isTs ? `tsx ${filename}` : `node ${filename}`,
    },
    ...(deps.length > 0 ? { dependencies } : {}),
    ...(isTs ? { devDependencies: { tsx: "^4.19.0" } } : {}),
  };

  const pkgContent = `${JSON.stringify(pkgJsonObj, null, 2)}\n`;
  const pkgFile: ResourceFileDTO = {
    id: `${resource.id}:package.json`,
    resourceId: resource.id,
    path: "package.json",
    content: pkgContent,
    language: "json",
    sizeBytes: new TextEncoder().encode(pkgContent).length,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return [mainFile, pkgFile];
}
