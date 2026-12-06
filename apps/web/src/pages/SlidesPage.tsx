import { useMemo, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { Presentation, Radio, Search } from "lucide-react";
import { isGoogleSlidesUrl } from "@repo/shared";
import { GoogleSlidesViewer } from "../components/GoogleSlidesViewer";
import { useDays } from "../context/DaysContext";
import { useWebRtcHost } from "../context/WebRtcHostContext";

export function SlidesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeDay } = useDays();
  const { setPanelOpen, status, connectedClients } = useWebRtcHost();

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
        (r) => r.type === "SLIDES" || isGoogleSlidesUrl(r.url)
      ),
    [activeDay]
  );

  const loadDeck = (url: string, title?: string) => {
    const trimmed = url.trim();
    if (!trimmed) return;
    const deckTitle = title?.trim() || "Google Slides Presentation";
    setInputUrl(trimmed);
    setActiveDeck({ url: trimmed, title: deckTitle });
    setSearchParams({ url: trimmed, title: deckTitle }, { replace: true });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    loadDeck(inputUrl);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-3 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-700/60 bg-amber-950/60 text-amber-300">
            <Presentation className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-zinc-100">
              Google Slides Stage
            </h1>
            <p className="text-xs text-zinc-400">
              Render any shared Google Slides deck and control it live via WebRTC Remote
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setPanelOpen(true)}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
            status === "hosting"
              ? "border-emerald-700/70 bg-emerald-950/70 text-emerald-300"
              : "border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
          }`}
        >
          <Radio className="h-3.5 w-3.5" />
          {status === "hosting"
            ? `Hosting (${connectedClients} remote${connectedClients === 1 ? "" : "s"})`
            : "Enable WebRTC Remote"}
        </button>
      </div>

      {/* URL Launcher */}
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3 sm:flex-row"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={inputUrl}
            onChange={(e) => setInputUrl(e.target.value)}
            placeholder="Paste a Google Slides URL or presentation ID..."
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 py-2 pr-3 pl-9 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
        >
          Load Deck
        </button>
      </form>

      {/* Active Day Slide Shortcuts */}
      {daySlideResources.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-zinc-400">
            Day {activeDay?.dayNumber} Decks:
          </span>
          {daySlideResources.map((res) => (
            <button
              key={res.id}
              type="button"
              onClick={() => res.url && loadDeck(res.url, res.title)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                activeDeck?.url === res.url
                  ? "border-emerald-600 bg-emerald-950/70 text-emerald-200"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white"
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
          onLoadUrl={loadDeck}
        />
      ) : (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 px-6 py-16 text-center">
          <Presentation className="mx-auto mb-3 h-10 w-10 text-zinc-600" />
          <p className="text-sm font-medium text-zinc-300">
            No presentation loaded yet
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Paste a shared Google Slides URL above, select a course deck, or push one
            from your WebRTC Remote.
          </p>
        </div>
      )}
    </div>
  );
}
