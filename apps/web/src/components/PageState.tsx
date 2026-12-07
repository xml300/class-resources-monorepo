import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

interface PageStateProps {
  loading?: boolean;
  error?: string | null;
  backTo?: string;
  backLabel?: string;
  loadingLabel?: string;
}

/** Shared loading / error / back-link shell for student detail pages. */
export function PageState({
  loading,
  error,
  backTo = "/",
  backLabel = "Back to Course",
  loadingLabel = "Loading...",
}: PageStateProps) {
  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-zinc-400">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-600 border-t-indigo-400" />
          {loadingLabel}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl py-16 text-center">
      <p className="text-sm text-rose-400">{error || "Item not found."}</p>
      <Link
        to={backTo}
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-800"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        {backLabel}
      </Link>
    </div>
  );
}
