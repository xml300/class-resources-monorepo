export type PerfCategory = "boot" | "challenge" | "project" | "command" | "api";

export interface PerfRecord {
  category: PerfCategory;
  totalMs: number;
  phases: Record<string, number>;
  meta?: Record<string, string | number | boolean>;
  timestamp: number;
}

const lastRecords = new Map<PerfCategory, PerfRecord>();

export interface PerfTracker {
  record(phase: string, durationMs: number): void;
  measure<T>(phase: string, fn: () => Promise<T>): Promise<T>;
  setMeta(key: string, value: string | number | boolean): void;
  finish(): PerfRecord;
}

export function startPerfRun(category: PerfCategory): PerfTracker {
  const startedAt = performance.now();
  const phases: Record<string, number> = {};
  const meta: Record<string, string | number | boolean> = {};

  return {
    record(phase: string, durationMs: number) {
      const rounded = Math.round(durationMs * 100) / 100;
      phases[phase] = (phases[phase] ?? 0) + rounded;
    },
    async measure<T>(phase: string, fn: () => Promise<T>): Promise<T> {
      const t0 = performance.now();
      try {
        return await fn();
      } finally {
        const elapsed = Math.round((performance.now() - t0) * 100) / 100;
        phases[phase] = (phases[phase] ?? 0) + elapsed;
      }
    },
    setMeta(key: string, value: string | number | boolean) {
      meta[key] = value;
    },
    finish(): PerfRecord {
      const rec: PerfRecord = {
        category,
        totalMs: Math.round((performance.now() - startedAt) * 100) / 100,
        phases,
        meta: Object.keys(meta).length > 0 ? meta : undefined,
        timestamp: Date.now(),
      };
      lastRecords.set(category, rec);
      return rec;
    },
  };
}

export function getLastPerfRecord(category: PerfCategory): PerfRecord | null {
  return lastRecords.get(category) ?? null;
}

export function clearPerfRecords(): void {
  lastRecords.clear();
}
