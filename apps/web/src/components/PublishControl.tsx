import { Clock, Eye, EyeOff, Loader2 } from "lucide-react";
import { getPublishStatus } from "@repo/shared";
import {
  formatPublishDateTime,
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
} from "../lib/publishStatus";

interface PublishStatusBadgeProps {
  publishedAt: string | null;
  onClick?: () => void;
  busy?: boolean;
}

export function PublishStatusBadge({
  publishedAt,
  onClick,
  busy = false,
}: PublishStatusBadgeProps) {
  const status = getPublishStatus(publishedAt);

  const config =
    status === "published"
      ? {
          icon: Eye,
          label: "Published",
          title: onClick
            ? `Published ${formatPublishDateTime(publishedAt)} — click to move to Draft`
            : `Published ${formatPublishDateTime(publishedAt)}`,
          classes:
            "border-emerald-800/70 bg-emerald-950/80 text-emerald-300" +
            (onClick ? " hover:border-emerald-600 hover:bg-emerald-900/70" : ""),
        }
      : status === "scheduled"
        ? {
            icon: Clock,
            label: `Scheduled · ${formatPublishDateTime(publishedAt)}`,
            title: onClick
              ? `Scheduled for ${formatPublishDateTime(publishedAt)} — click to publish now`
              : `Scheduled for ${formatPublishDateTime(publishedAt)}`,
            classes:
              "border-amber-800/70 bg-amber-950/80 text-amber-300" +
              (onClick ? " hover:border-amber-600 hover:bg-amber-900/70" : ""),
          }
        : {
            icon: EyeOff,
            label: "Draft",
            title: onClick ? "Draft — click to publish now" : "Draft",
            classes:
              "border-zinc-700 bg-zinc-800/80 text-zinc-400" +
              (onClick
                ? " hover:border-emerald-700/70 hover:bg-emerald-950/60 hover:text-emerald-300"
                : ""),
          };

  const Icon = config.icon;
  const baseClass = `inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${config.classes}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        title={config.title}
        className={`${baseClass} cursor-pointer disabled:cursor-wait disabled:opacity-60`}
      >
        {busy ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Icon className="h-3 w-3" />
        )}
        {config.label}
      </button>
    );
  }

  return (
    <span title={config.title} className={baseClass}>
      <Icon className="h-3 w-3" />
      {config.label}
    </span>
  );
}

interface PublishControlProps {
  value: string | null;
  onChange: (nextIso: string | null) => void;
}

export function PublishControl({ value, onChange }: PublishControlProps) {
  const status = getPublishStatus(value);
  const mode: "draft" | "now" | "schedule" =
    value === null ? "draft" : status === "scheduled" ? "schedule" : "now";

  const setDraft = () => onChange(null);
  const setNow = () => onChange(new Date().toISOString());
  const setSchedule = () => {
    if (value && getPublishStatus(value) === "scheduled") return;
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    tomorrow.setMinutes(0, 0, 0);
    onChange(tomorrow.toISOString());
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-300">Visibility</span>
        <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={setDraft}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              mode === "draft"
                ? "bg-zinc-700 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Draft
          </button>
          <button
            type="button"
            onClick={setNow}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              mode === "now"
                ? "bg-emerald-800 text-emerald-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Publish Now
          </button>
          <button
            type="button"
            onClick={setSchedule}
            className={`rounded-md px-2.5 py-1 font-medium transition ${
              mode === "schedule"
                ? "bg-amber-800 text-amber-50"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Schedule
          </button>
        </div>
      </div>

      {mode === "schedule" && value !== null && (
        <div>
          <label className="mb-1 block text-[11px] text-zinc-400">
            Publish date &amp; time
          </label>
          <input
            type="datetime-local"
            value={toDatetimeLocalValue(value)}
            onChange={(e) => onChange(fromDatetimeLocalValue(e.target.value))}
            className="w-full rounded-lg border border-zinc-700/90 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-100 transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}
