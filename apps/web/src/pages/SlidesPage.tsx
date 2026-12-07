import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Presentation, Search } from "lucide-react";
import { isGoogleSlidesUrl } from "@repo/shared";
import { GoogleSlidesViewer } from "../components/GoogleSlidesViewer";
import { useDays } from "../context/DaysContext";

export function SlidesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeDay } = useDays();

  const initialUrl = searchParams.get("url") || "";
  const initialTitle = searchParams.get("title") || "Google Slides Presentation";

  const [inputUrl, setInputUrl] = useState(initialUrl);
  const [activeDeck, setActiveDeck] = useState<{
    url: string;
    title: string;
  } | null>(initialUrl ? { url: initialUrl, title: initialTitle } : null);

  const daySlideResources = useMemo(
    () =>
      (activeDay?.resources ?? []).filter(
        (r) => (r.type === "SLIDES" || isGoogleSlidesUrl(r.url)) && Boolean(r.url)
      ),
    [activeDay]
  );

  const loadDeck = useCallback(
    (url: string, title?: string) => {
      const trimmed = url.trim();
      if (!trimmed) return;
      const deckTitle = title?.trim() || "Google Slides Presentation";
      setInputUrl(trimmed);
      setActiveDeck({ url: trimmed, title: deckTitle });
      setSearchParams({ url: trimmed, title: deckTitle }, { replace: true });
    },
    [setSearchParams]
  );

  // Auto-load the active day's first slide deck when day changes and no explicit URL param is set
  useEffect(() => {
    if (initialUrl) return;
    const first = daySlideResources[0];
    if (first?.url) {
      setInputUrl(first.url);
      setActiveDeck({ url: first.url, title: first.title });
    } else {
      setInputUrl("");
      setActiveDeck(null);
    }
  }, [activeDay?.id, initialUrl, daySlideResources]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    loadDeck(inputUrl);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-3 px-4 py-4 sm:px-6">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-base font-semibold tracking-tight text-zinc-100">
          Google Slides
        </h1>

        {/* Flat Inline URL Launcher */}
        <form
          onSubmit={handleSubmit}
          className="flex w-full items-center gap-2 sm:max-w-md"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              placeholder="Paste Google Slides URL or ID..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900/70 py-1.5 pr-3 pl-8 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-600"
          >
            Load
          </button>
        </form>
      </div>

      {/* Active Day Slide Shortcuts */}
      {daySlideResources.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-zinc-500">
            Day {activeDay?.dayNumber}:
          </span>
          {daySlideResources.map((res) => (
            <button
              key={res.id}
              type="button"
              onClick={() => res.url && loadDeck(res.url, res.title)}
              className={`rounded-md px-2.5 py-1 text-left text-xs font-medium transition ${
                activeDeck?.url === res.url
                  ? "bg-emerald-950/80 text-emerald-300"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              }`}
            >
              {res.title}
            </button>
          ))}
        </div>
      )}

      {/* Viewer */}
      {activeDeck ? (
        <GoogleSlidesViewer
          url={activeDeck.url}
          title={activeDeck.title}
          hideTitle={daySlideResources.length > 0}
          onLoadUrl={loadDeck}
        />
      ) : (
        <div className="py-16 text-center">
          <Presentation className="mx-auto mb-2.5 h-8 w-8 text-zinc-600" />
          <p className="text-sm font-medium text-zinc-300">
            No presentation loaded
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Paste a Google Slides URL above to start presenting.
          </p>
        </div>
      )}
    </div>
  );
}
