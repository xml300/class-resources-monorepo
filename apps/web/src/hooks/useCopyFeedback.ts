import { useCallback, useEffect, useRef, useState } from "react";

/** Copies text to clipboard and toggles a `copied` flag for `durationMs` with safe unmount cleanup. */
export function useCopyFeedback(durationMs = 1500) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, durationMs);
      } catch {
        // ignore clipboard errors
      }
    },
    [durationMs]
  );

  return { copied, copy };
}
