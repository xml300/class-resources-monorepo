import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { isGoogleSlidesUrl, type ResourceWithDayDTO } from "@repo/shared";
import { api } from "../lib/api";
import { useDays } from "../context/DaysContext";
import { ResourceBadge } from "../components/ResourceBadge";
import { MarkdownContent } from "../components/MarkdownContent";
import { GoogleSlidesViewer } from "../components/GoogleSlidesViewer";
import { StudentSidebar, useStudentSidebar } from "../layouts/StudentLayout";
import { PageState } from "../components/PageState";
import { useMarkdownResource } from "../hooks/useMarkdownResource";
import { isRawCodeDescription } from "../lib/resourceUtils";
import { slugifyHeading } from "../lib/markdownUtils";

function normalizeTitle(text: string): string {
  return text.toLowerCase().replace(/[`*_~#]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function stripDuplicateLeadingH1(markdown: string, title: string): string {
  const lines = markdown.split(/\r?\n/);
  const firstIdx = lines.findIndex((l) => l.trim().length > 0);
  if (firstIdx === -1) return markdown;
  const match = /^#\s+(.+)$/.exec(lines[firstIdx].trim());
  if (match && normalizeTitle(match[1]) === normalizeTitle(title)) {
    return lines.slice(firstIdx + 1).join("\n").replace(/^\s+/, "");
  }
  return markdown;
}

function extractTocHeadings(markdown: string): { id: string; text: string; level: number }[] {
  const headings: { id: string; text: string; level: number }[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const match = /^(#{2,3})\s+(.+)$/.exec(line.trim());
    if (match) {
      const text = match[2].replace(/[`*_~]/g, "").trim();
      headings.push({ id: slugifyHeading(text), text, level: match[1].length });
    }
  }
  return headings;
}

function isNoisyOrDuplicateDescription(description: string | null | undefined, markdown: string): boolean {
  if (!description?.trim()) return true;
  if (isRawCodeDescription(description) || description.includes("// ")) return true;
  if (markdown) {
    const cleanDesc = normalizeTitle(description).slice(0, 60);
    if (cleanDesc.length >= 20 && normalizeTitle(markdown.slice(0, 400)).includes(cleanDesc)) return true;
  }
  return false;
}

export function ResourceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { closeSidebar } = useStudentSidebar();
  const { syncActiveDayNumber } = useDays();
  const [resource, setResource] = useState<ResourceWithDayDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getPublicResource(id);
        if (!active) return;
        setResource(data);
        syncActiveDayNumber(data.day.dayNumber);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load resource");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [id, syncActiveDayNumber]);

  const { markdownContent, refreshing, handleRefresh } = useMarkdownResource(resource, setResource);
  const markdownBody = markdownContent ?? "";
  const displayMarkdown = useMemo(
    () => (markdownBody && resource ? stripDuplicateLeadingH1(markdownBody, resource.title) : markdownBody),
    [markdownBody, resource]
  );
  const tocHeadings = useMemo(
    () => (displayMarkdown ? extractTocHeadings(displayMarkdown) : []),
    [displayMarkdown]
  );

  if (loading || error || !resource) {
    return (
      <PageState
        loading={loading}
        error={error || "Resource not found"}
        backLabel="Back to Class Materials"
      />
    );
  }

  const isSlides = isGoogleSlidesUrl(resource.url);
  const showDescription = !isNoisyOrDuplicateDescription(
    resource.description,
    displayMarkdown
  );

  return (
    <div
      className={
        isSlides ? "mx-auto max-w-5xl space-y-4" : "mx-auto max-w-3xl space-y-6"
      }
    >
      {!isSlides && tocHeadings.length > 0 && (
        <StudentSidebar
          icon={<BookOpen className="h-4 w-4 text-emerald-400" />}
          title="Contents"
          badge={
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {tocHeadings.length}
            </span>
          }
        >
          <ul className="space-y-1">
            {tocHeadings.map((h, idx) => (
              <li key={`${h.id}-${idx}`}>
                <a
                  href={`#${h.id}`}
                  onClick={closeSidebar}
                  className={`block truncate rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800/80 hover:text-emerald-300 ${
                    h.level === 3 ? "pl-5 text-zinc-400" : ""
                  }`}
                >
                  {h.text}
                </a>
              </li>
            ))}
          </ul>
        </StudentSidebar>
      )}

      {/* Top Back Link + Quiet Inline Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to={`/?day=${resource.day.dayNumber}`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-emerald-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Day {resource.day.dayNumber} Materials
        </Link>

        {!isSlides && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
            {resource.url && (
              <a
                href={resource.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-emerald-300"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Source
              </a>
            )}
          </div>
        )}
      </div>

      {/* Borderless Editorial Header */}
      <header className="space-y-2 border-b border-zinc-800/80 pb-4">
        <ResourceBadge type={resource.type} />
        <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">
          {resource.title}
        </h1>
        {showDescription && (
          <p className="text-sm leading-relaxed text-zinc-400">
            {resource.description}
          </p>
        )}
      </header>

      {/* Google Slides Deck Renderer */}
      {resource.url && isSlides && (
        <GoogleSlidesViewer
          url={resource.url}
          title={resource.title}
          hideTitle
        />
      )}

      {/* Document Body (Directly on Canvas) */}
      {(displayMarkdown || !isSlides) && (
        <article className="pb-8">
          {displayMarkdown ? (
            <MarkdownContent content={displayMarkdown} />
          ) : (
            <p className="text-sm text-zinc-500 italic">
              No markdown content available.{" "}
              {resource.url ? (
                <a
                  href={resource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-emerald-400 underline"
                >
                  Open external link
                </a>
              ) : null}
            </p>
          )}
        </article>
      )}
    </div>
  );
}
