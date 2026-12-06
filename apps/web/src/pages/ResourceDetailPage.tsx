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

function isMarkdownUrl(url: string | null): boolean {
  if (!url) return false;
  const clean = url.split("?")[0].split("#")[0].toLowerCase();
  return clean.endsWith(".md") || clean.endsWith(".markdown");
}

function normalizeTitle(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~#]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stripDuplicateLeadingH1(markdown: string, title: string): string {
  const lines = markdown.split(/\r?\n/);
  const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0);
  if (firstNonEmptyIdx === -1) return markdown;
  const match = /^#\s+(.+)$/.exec(lines[firstNonEmptyIdx].trim());
  if (!match) return markdown;
  if (normalizeTitle(match[1]) === normalizeTitle(title)) {
    return lines.slice(firstNonEmptyIdx + 1).join("\n").replace(/^\s+/, "");
  }
  return markdown;
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function extractTocHeadings(markdown: string): { id: string; text: string; level: number }[] {
  const headings: { id: string; text: string; level: number }[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,3})\s+(.+)$/.exec(line.trim());
    if (match) {
      const text = match[2].replace(/[`*_~]/g, "").trim();
      headings.push({
        id: slugifyHeading(text),
        text,
        level: match[1].length,
      });
    }
  }
  return headings;
}

function isNoisyOrDuplicateDescription(
  description: string | null | undefined,
  markdown: string
): boolean {
  if (!description) return true;
  const trimmed = description.trim();
  if (!trimmed) return true;
  // Raw code/env snippet auto-extracted as description
  if (
    /^(const |let |var |import |export |function |class |SELECT |CREATE |[A-Z0-9_]+=)/i.test(
      trimmed
    ) ||
    trimmed.includes("=>") ||
    trimmed.includes("// ")
  ) {
    return true;
  }
  // Repeats the opening text of the markdown body
  if (markdown) {
    const cleanDesc = normalizeTitle(trimmed).slice(0, 60);
    const cleanBody = normalizeTitle(markdown.slice(0, 400));
    if (cleanDesc.length >= 20 && cleanBody.includes(cleanDesc)) {
      return true;
    }
  }
  return false;
}

export function ResourceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { closeSidebar } = useStudentSidebar();
  const { syncActiveDayNumber } = useDays();
  const [resource, setResource] = useState<ResourceWithDayDTO | null>(null);
  const [fetchedMarkdown, setFetchedMarkdown] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        setFetchedMarkdown(null);
        const data = await api.getPublicResource(id);
        if (!active) return;
        setResource(data);
        syncActiveDayNumber(data.day.dayNumber);

        if (!data.content && data.url && isMarkdownUrl(data.url)) {
          const res = await fetch(data.url, { cache: "no-store" });
          if (res.ok && active) {
            setFetchedMarkdown(await res.text());
          }
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load resource"
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, syncActiveDayNumber]);

  const handleRefresh = async () => {
    if (!resource || refreshing) return;
    setRefreshing(true);
    try {
      await api.refreshResourceMarkdown(resource.dayId, resource.id);
      const updated = await api.getPublicResource(resource.id);
      setResource(updated);
      if (!updated.content && updated.url && isMarkdownUrl(updated.url)) {
        const res = await fetch(updated.url, { cache: "no-store" });
        if (res.ok) {
          setFetchedMarkdown(await res.text());
        }
      }
    } catch {
      // keep existing view on transient refresh failure
    } finally {
      setRefreshing(false);
    }
  };

  const markdownBody = resource?.content ?? fetchedMarkdown ?? "";
  const displayMarkdown = useMemo(
    () =>
      markdownBody && resource
        ? stripDuplicateLeadingH1(markdownBody, resource.title)
        : markdownBody,
    [markdownBody, resource]
  );
  const tocHeadings = useMemo(
    () => (displayMarkdown ? extractTocHeadings(displayMarkdown) : []),
    [displayMarkdown]
  );

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  if (error || !resource) {
    return (
      <div className="mx-auto max-w-3xl">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-400 hover:text-emerald-300"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Class Materials
        </Link>
        <div className="mt-4 rounded-xl border border-red-900/60 bg-red-950/40 p-6 text-red-300">
          {error || "Resource not found"}
        </div>
      </div>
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
