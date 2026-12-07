import { useCallback, useEffect, useState } from "react";

export function readCompletedIds(storageKey: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function getCompletedCount(storageKey: string): number {
  return readCompletedIds(storageKey).length;
}

/** Manages a persisted localStorage checklist of completed item IDs. */
export function useChecklistProgress(storageKey: string | null) {
  const [completedIds, setCompletedIds] = useState<string[]>(() =>
    storageKey ? readCompletedIds(storageKey) : []
  );

  useEffect(() => {
    setCompletedIds(storageKey ? readCompletedIds(storageKey) : []);
  }, [storageKey]);

  const persist = useCallback(
    (next: string[]) => {
      if (!storageKey) return;
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
    },
    [storageKey]
  );

  const toggle = useCallback(
    (id: string) => {
      setCompletedIds((prev) => {
        const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const markComplete = useCallback(
    (id: string) => {
      setCompletedIds((prev) => {
        if (prev.includes(id)) return prev;
        const next = [...prev, id];
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const reset = useCallback(() => {
    setCompletedIds([]);
    if (!storageKey) return;
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
  }, [storageKey]);

  return { completedIds, toggle, markComplete, reset };
}
