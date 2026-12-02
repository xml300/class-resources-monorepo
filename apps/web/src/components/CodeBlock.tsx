import { useMemo, useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { inferCodeLanguage, type CodeLanguage } from "@repo/shared";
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
  className = "",
}: CodeBlockProps) {
  const normalizedLang = useMemo(
    () => inferCodeLanguage(filename, language, code) ?? "plaintext",
    [filename, language, code]
  );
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

  return (
    <div
      className={`group relative overflow-hidden rounded-xl border border-zinc-800/90 bg-[#111216] shadow-xs ${className}`}
    >
      {/* Floating top-right action buttons */}
      <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-lg border border-zinc-800/80 bg-[#18191f]/90 p-0.5 backdrop-blur-xs">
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

      {/* Read-only wrapped CodeMirror body */}
      <CodeMirrorEditor
        value={normalizedCode}
        language={normalizedLang}
        readOnly
        autoHeight
        wrapLines
        showLineNumbers={defaultShowLineNumbers}
      />
    </div>
  );
}
