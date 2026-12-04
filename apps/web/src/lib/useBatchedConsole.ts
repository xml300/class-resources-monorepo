import { useCallback, useEffect, useRef, useState } from "react";

const TRUNCATION_PREFIX = "... [earlier output truncated]\n";

function capConsoleText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keepLen = Math.max(0, maxChars - TRUNCATION_PREFIX.length);
  return `${TRUNCATION_PREFIX}${text.slice(text.length - keepLen)}`;
}

/**
 * Coalesces high-frequency terminal/stdout chunks into at most one React state
 * update per animation frame while capping total retained output length.
 */
export function useBatchedConsole(maxChars = 200_000) {
  const [output, setOutput] = useState<string>("");
  const currentRef = useRef<string>("");
  const pendingRef = useRef<string[]>([]);
  const rafRef = useRef<number | null>(null);

  const flush = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (pendingRef.current.length === 0) return;
    const joined = pendingRef.current.join("");
    pendingRef.current = [];
    const next = capConsoleText(currentRef.current + joined, maxChars);
    currentRef.current = next;
    setOutput(next);
  }, [maxChars]);

  const append = useCallback(
    (chunk: string) => {
      if (!chunk) return;
      pendingRef.current.push(chunk);
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          flush();
        });
      }
    },
    [flush]
  );

  const clear = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingRef.current = [];
    currentRef.current = "";
    setOutput("");
  }, []);

  const set = useCallback(
    (text: string) => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingRef.current = [];
      const next = capConsoleText(text, maxChars);
      currentRef.current = next;
      setOutput(next);
    },
    [maxChars]
  );

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  return { output, append, clear, set, flush };
}
