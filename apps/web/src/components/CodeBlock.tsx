import { useMemo, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileCode2,
  WrapText,
} from "lucide-react";
import {
  CODE_LANGUAGE_LABELS,
  inferCodeLanguage,
  type CodeLanguage,
} from "@repo/shared";
import { CodeMirrorEditor } from "./CodeMirrorEditor";

const LANGUAGE_EXTENSIONS: Record<CodeLanguage, string> = {
  typescript: "ts",
  javascript: "js",
  tsx: "tsx",
  jsx: "jsx",
  bash: "sh",
  json: "json",
  sql: "sql",
  dockerfile: "Dockerfile",
  html: "html",
  css: "css",
  yaml: "yml",
  markdown: "md",
  python: "py",
  diff: "diff",
  plaintext: "txt",
};

const LANGUAGE_ICON_COLORS: Partial<Record<CodeLanguage, string>> = {
  typescript: "text-sky-400",
  tsx: "text-sky-400",
  javascript: "text-amber-300",
  jsx: "text-amber-300",
  json: "text-yellow-300",
  html: "text-orange-400",
  css: "text-blue-400",
  python: "text-emerald-400",
  bash: "text-emerald-300",
  sql: "text-purple-400",
  yaml: "text-rose-300",
  markdown: "text-zinc-300",
  dockerfile: "text-sky-300",
};

export interface CodeBlockProps {
  code: string;
  language?: string | null;
  filename?: string | null;
  title?: string | null;
  defaultShowLineNumbers?: boolean;
  allowDownload?: boolean;
  compact?: boolean;
  className?: string;
}

export function CodeBlock({
  code,
  language,
  filename,
  title,
  defaultShowLineNumbers = true,
  allowDownload = false,
  compact = false,
  className = "",
}: CodeBlockProps) {
  const normalizedLang = useMemo(
    () => inferCodeLanguage(filename, language) ?? "plaintext",
    [filename, language]
  );
  const [wrapLines, setWrapLines] = useState(false);
  const [copied, setCopied] = useState(false);

  const normalizedCode = useMemo(
    () => code.replace(/\r\n/g, "\n").replace(/\n$/, ""),
    [code]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(normalizedCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard errors in unsupported contexts
    }
  };

  const handleDownload = () => {
    const ext = LANGUAGE_EXTENSIONS[normalizedLang] ?? "txt";
    const slug = (title || "snippet")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const downloadName =
      filename ||
      (ext === "Dockerfile" ? "Dockerfile" : `${slug || "snippet"}.${ext}`);

    const blob = new Blob([normalizedCode + "\n"], {
      type: "text/plain;charset=utf-8",
    });
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  };

  const tabLabel =
    filename ||
    CODE_LANGUAGE_LABELS[normalizedLang] ||
    language?.trim() ||
    "Code";
  const iconColor = LANGUAGE_ICON_COLORS[normalizedLang] ?? "text-emerald-400";

  return (
    <div
      className={`overflow-hidden rounded-xl border border-zinc-800/90 bg-[#111216] shadow-xs ${className}`}
    >
      {/* VS Code–style single-row tab bar */}
      <div className="flex h-9 items-center justify-between gap-2 border-b border-zinc-800/90 bg-[#18191f] pr-2">
        <div className="flex h-full min-w-0 items-center">
          <div className="flex h-full min-w-0 items-center gap-1.5 border-t-2 border-r border-t-emerald-500 border-r-zinc-800/90 bg-[#111216] px-3">
            <FileCode2 className={`h-3.5 w-3.5 shrink-0 ${iconColor}`} />
            <span className="truncate font-mono text-xs text-zinc-200">
              {tabLabel}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!compact && (
            <button
              type="button"
              onClick={() => setWrapLines((prev) => !prev)}
              title={wrapLines ? "Disable word wrap" : "Toggle word wrap"}
              aria-label={wrapLines ? "Disable word wrap" : "Toggle word wrap"}
              className={`rounded-md p-1.5 transition ${
                wrapLines
                  ? "bg-emerald-950/70 text-emerald-300"
                  : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              <WrapText className="h-3.5 w-3.5" />
            </button>
          )}

          {allowDownload && (
            <button
              type="button"
              onClick={handleDownload}
              title="Download file"
              aria-label="Download file"
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            title={copied ? "Copied" : "Copy code"}
            aria-label={copied ? "Copied" : "Copy code"}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Read-only CodeMirror body */}
      <CodeMirrorEditor
        value={normalizedCode}
        language={normalizedLang}
        readOnly
        autoHeight
        wrapLines={wrapLines}
        showLineNumbers={defaultShowLineNumbers}
      />
    </div>
  );
}
