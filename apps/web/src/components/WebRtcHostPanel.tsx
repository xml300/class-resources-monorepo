import { useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Power,
  Radio,
  Smartphone,
  X,
} from "lucide-react";
import { useWebRtcHost } from "../context/WebRtcHostContext";

export function WebRtcHostPanel() {
  const {
    status,
    roomCode,
    connectedClients,
    error,
    panelOpen,
    setPanelOpen,
    startHosting,
    stopHosting,
    recentLogs,
  } = useWebRtcHost();

  const [copiedField, setCopiedField] = useState<"code" | "url" | null>(null);

  if (!panelOpen) return null;

  const remoteUrl = roomCode
    ? `${window.location.origin}/remote/${encodeURIComponent(roomCode)}`
    : null;

  const copyText = async (text: string, field: "code" | "url") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <>
      <div
        onClick={() => setPanelOpen(false)}
        className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs sm:hidden"
      />
      <div className="fixed inset-x-3 top-16 z-50 mx-auto max-w-sm rounded-2xl border border-zinc-700/80 bg-zinc-950/98 p-4 shadow-2xl ring-1 ring-white/10 backdrop-blur sm:left-auto sm:right-5 sm:mx-0 sm:w-96">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                status === "hosting"
                  ? "bg-emerald-950/90 text-emerald-400"
                  : "bg-zinc-900 text-zinc-400"
              }`}
            >
              <Radio className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                WebRTC Remote Host
              </h3>
              <p className="text-[11px] text-zinc-300">
                Control this page, slides &amp; editor from your phone
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen(false)}
            aria-label="Close remote host panel"
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-3">
          {error && (
            <div className="rounded-xl border border-red-900/70 bg-red-950/40 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {status === "idle" || status === "error" ? (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-zinc-400">
                Start a peer-to-peer WebRTC host session to control navigation,
                slides, and the live code editor from your phone.
              </p>
              <button
                type="button"
                onClick={() => void startHosting()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
              >
                <Radio className="h-4 w-4" />
                {status === "error"
                  ? "Retry Remote Host Session"
                  : "Start Remote Host Session"}
              </button>
            </div>
          ) : status === "starting" ? (
            <div className="flex items-center justify-between gap-2 py-3 text-xs text-zinc-300">
              <span className="inline-flex items-center gap-2">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
                Creating signaling room...
              </span>
              <button
                type="button"
                onClick={() => void stopHosting()}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
              >
                Cancel
              </button>
            </div>
          ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2.5">
              <div>
                <div className="text-[10px] font-medium tracking-wider text-zinc-500 uppercase">
                  Room Code
                </div>
                <div className="font-mono text-lg font-bold tracking-widest text-emerald-300">
                  {roomCode}
                </div>
              </div>
              <button
                type="button"
                onClick={() => roomCode && void copyText(roomCode, "code")}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
              >
                {copiedField === "code" ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>

            {remoteUrl && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  Open on phone or controller tab:
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={remoteUrl}
                    className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText(remoteUrl, "url")}
                    title="Copy remote link"
                    className="rounded-lg border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-200 hover:bg-zinc-700"
                  >
                    {copiedField === "url" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <a
                    href={remoteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open remote in new tab"
                    className="rounded-lg border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-200 hover:bg-zinc-700"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-zinc-300">
                <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
                Connected Remotes
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  connectedClients > 0
                    ? "bg-emerald-950 text-emerald-300"
                    : "bg-zinc-800 text-zinc-400"
                }`}
              >
                {connectedClients}
              </span>
            </div>

            {recentLogs.length > 0 && (
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                  Recent Commands
                </div>
                <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-zinc-300">
                  {recentLogs.slice(0, 6).map((log) => (
                    <li key={log.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">{log.summary}</span>
                      <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                        {new Date(log.time).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              onClick={() => void stopHosting()}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-red-900/70 bg-red-950/40 px-3 py-2 text-xs font-medium text-red-300 transition hover:bg-red-950/80"
            >
              <Power className="h-3.5 w-3.5" />
              Stop Hosting Session
            </button>
          </div>
        )}
      </div>
      </div>
    </>
  );
}
