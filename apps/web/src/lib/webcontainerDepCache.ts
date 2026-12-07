import type { WebContainer } from "@webcontainer/api";

export const FAST_NPM_INSTALL_ARGS = [
  "install",
  "--prefer-offline",
  "--no-audit",
  "--no-fund",
  "--progress=false",
  "--loglevel=error",
];

export const FAST_NPM_ENV: Record<string, string> = {
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  CI: "true",
};

const CONTAINER_DEP_CACHE_ROOT = ".wc-dep-cache";
const IDB_NAME = "wc-dep-cache-v1";
const IDB_STORE = "deps";
const IDB_VERSION = 1;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 10;

interface DepCacheRecord {
  hash: string;
  lockfile?: string;
  snapshot?: Uint8Array;
  snapshotBytes?: number;
  updatedAt: number;
}

const pendingSaves = new Set<Promise<void>>();
let dbPromise: Promise<IDBDatabase> | null = null;

function hashStringPair(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * Computes a deterministic, filesystem-safe dependency hash from sorted
 * `dependencies` and `devDependencies` in package.json, or `null` when empty.
 */
export function computeCanonicalDepsHash(pkgJsonContent: string): string | null {
  try {
    const parsed = JSON.parse(pkgJsonContent) as {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    };
    const sortEntries = (obj: Record<string, unknown> | undefined) =>
      obj && typeof obj === "object"
        ? Object.keys(obj)
            .sort()
            .map((k) => [k, String(obj[k] ?? "")])
        : [];

    const deps = sortEntries(parsed.dependencies);
    const devDeps = sortEntries(parsed.devDependencies);
    const totalCount = deps.length + devDeps.length;
    if (totalCount === 0) return null;

    const canonical = JSON.stringify({ deps, devDeps });
    return `deps_${totalCount}_${hashStringPair(canonical)}`;
  } catch {
    return null;
  }
}

const stashedContainerHashes = new WeakMap<WebContainer, Set<string>>();

export async function stashNodeModules(
  wc: WebContainer,
  targetDir: string,
  hash: string
): Promise<boolean> {
  if (!hash) return false;
  try {
    await wc.fs.readdir(`${targetDir}/node_modules`);
  } catch {
    return false;
  }

  const cacheDir = `${CONTAINER_DEP_CACHE_ROOT}/${hash}`;
  const cachedNodeModules = `${cacheDir}/node_modules`;
  try {
    await wc.fs.mkdir(cacheDir, { recursive: true });
    await wc.fs
      .rm(cachedNodeModules, { recursive: true, force: true })
      .catch(() => {});
    await wc.fs.rename(`${targetDir}/node_modules`, cachedNodeModules);

    const cachedLock = `${cacheDir}/package-lock.json`;
    await wc.fs.rm(cachedLock, { force: true }).catch(() => {});
    await wc.fs
      .rename(`${targetDir}/package-lock.json`, cachedLock)
      .catch(() => {});

    let set = stashedContainerHashes.get(wc);
    if (!set) {
      set = new Set<string>();
      stashedContainerHashes.set(wc, set);
    }
    set.add(hash);
    return true;
  } catch {
    return false;
  }
}

export async function restoreNodeModulesFromContainerCache(
  wc: WebContainer,
  targetDir: string,
  hash: string
): Promise<boolean> {
  if (!hash) return false;
  const cachedSet = stashedContainerHashes.get(wc);
  if (!cachedSet || !cachedSet.has(hash)) {
    return false;
  }

  const cacheDir = `${CONTAINER_DEP_CACHE_ROOT}/${hash}`;
  const cachedNodeModules = `${cacheDir}/node_modules`;
  try {
    await wc.fs.mkdir(targetDir, { recursive: true }).catch(() => {});
    await wc.fs
      .rm(`${targetDir}/node_modules`, { recursive: true, force: true })
      .catch(() => {});
    await wc.fs.rename(cachedNodeModules, `${targetDir}/node_modules`);
    await wc.fs
      .rename(
        `${cacheDir}/package-lock.json`,
        `${targetDir}/package-lock.json`
      )
      .catch(() => {});
    cachedSet.delete(hash);
    return true;
  } catch {
    cachedSet.delete(hash);
    return false;
  }
}

export function preopenDepCacheDb(): void {
  void openDepCacheDb()?.catch(() => {});
}

function openDepCacheDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "hash" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open IndexedDB dep cache"));
    };
  });

  return dbPromise;
}

function idbGetRecord(db: IDBDatabase, hash: string): Promise<DepCacheRecord | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(hash);
    req.onsuccess = () => resolve(req.result as DepCacheRecord | undefined);
    req.onerror = () => reject(req.error ?? new Error("IDB get failed"));
  });
}

function idbGetAllRecords(db: IDBDatabase): Promise<DepCacheRecord[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const store = tx.objectStore(IDB_STORE);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as DepCacheRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error("IDB getAll failed"));
  });
}

function idbPutRecord(db: IDBDatabase, record: DepCacheRecord): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    const store = tx.objectStore(IDB_STORE);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IDB put failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IDB transaction aborted"));
  });
}

function idbPutWithEviction(
  db: IDBDatabase,
  record: DepCacheRecord
): Promise<void> {
  return idbGetAllRecords(db)
    .then(
      (all) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          const store = tx.objectStore(IDB_STORE);

          if (record.snapshot) {
            const withSnapshots = all
              .filter((r) => r.hash !== record.hash && r.snapshot)
              .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
            const excess = withSnapshots.length + 1 - MAX_SNAPSHOT_ENTRIES;
            for (let i = 0; i < excess; i++) {
              const victim = withSnapshots[i];
              if (victim.lockfile) {
                store.put({
                  hash: victim.hash,
                  lockfile: victim.lockfile,
                  updatedAt: victim.updatedAt,
                });
              } else {
                store.delete(victim.hash);
              }
            }
          }

          store.put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error("IDB put failed"));
          tx.onabort = () =>
            reject(tx.error ?? new Error("IDB transaction aborted"));
        })
    )
    .catch(() => idbPutRecord(db, record));
}

export async function tryRestoreDepsFromIndexedDb(
  wc: WebContainer,
  targetDir: string,
  hash: string
): Promise<"snapshot" | "lockfile" | "miss"> {
  if (!hash) return "miss";
  try {
    const dbP = openDepCacheDb();
    if (!dbP) return "miss";
    const db = await dbP;
    const record = await idbGetRecord(db, hash);
    if (!record) return "miss";

    if (record.snapshot && record.snapshot.byteLength > 0) {
      try {
        await wc.fs.mkdir(`${targetDir}/node_modules`, { recursive: true });
        // Transfer copy via .slice() so cached Uint8Array isn't detached by wc.mount
        await wc.mount(record.snapshot.slice(), {
          mountPoint: `${targetDir}/node_modules`,
        });
        if (record.lockfile) {
          await wc.fs
            .writeFile(`${targetDir}/package-lock.json`, record.lockfile)
            .catch(() => {});
        }
        void idbPutRecord(db, { ...record, updatedAt: Date.now() }).catch(
          () => {}
        );
        return "snapshot";
      } catch {
        // Fall through to lockfile fallback if snapshot mount failed
      }
    }

    if (record.lockfile) {
      await wc.fs.writeFile(`${targetDir}/package-lock.json`, record.lockfile);
      return "lockfile";
    }
    return "miss";
  } catch {
    return "miss";
  }
}

export function saveDepsToIndexedDb(
  wc: WebContainer,
  targetDir: string,
  hash: string
): Promise<void> {
  if (!hash) return Promise.resolve();
  const dbP = openDepCacheDb();
  if (!dbP) return Promise.resolve();

  const task = (async () => {
    try {
      const [lockfile, exported] = await Promise.all([
        wc.fs
          .readFile(`${targetDir}/package-lock.json`, "utf-8")
          .catch(() => undefined),
        wc
          .export(`${targetDir}/node_modules`, { format: "binary" })
          .catch(() => undefined),
      ]);

      let snapshot: Uint8Array | undefined;
      if (
        exported instanceof Uint8Array &&
        exported.byteLength > 0 &&
        exported.byteLength <= MAX_SNAPSHOT_BYTES
      ) {
        snapshot = exported;
      }

      if (!lockfile && !snapshot) return;

      const db = await dbP;
      await idbPutWithEviction(db, {
        hash,
        ...(lockfile ? { lockfile } : {}),
        ...(snapshot
          ? { snapshot, snapshotBytes: snapshot.byteLength }
          : {}),
        updatedAt: Date.now(),
      });
    } catch {
      // Cache persistence failure should never fail user execution
    }
  })();

  pendingSaves.add(task);
  void task.finally(() => {
    pendingSaves.delete(task);
  });
  return task;
}

export async function flushPendingDepCacheSaves(
  timeoutMs = 1500
): Promise<void> {
  if (pendingSaves.size === 0) return;
  await Promise.race([
    Promise.all([...pendingSaves]),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

export interface EnsureDepsOptions {
  depsHash: string;
  perf: {
    measure: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
    record: (key: string, ms: number) => void;
  };
  onBeforeInstall: () => void;
  runInstall: () => Promise<number>;
}

/**
 * 3-tier dependency installation waterfall:
 * 1. Container-local node_modules stash
 * 2. IndexedDB binary snapshot / lockfile restore
 * 3. Fallback `npm install` + background IDB snapshot save
 */
export async function ensureDepsInstalled(
  wc: WebContainer,
  targetDir: string,
  opts: EnsureDepsOptions
): Promise<{ ok: boolean; exitCode: number; pendingSave: Promise<void> | null }> {
  const { depsHash, perf, onBeforeInstall, runInstall } = opts;

  const containerHit = await perf.measure("depCacheMs", () =>
    restoreNodeModulesFromContainerCache(wc, targetDir, depsHash)
  );
  if (containerHit) {
    perf.record("npmInstallMs", 0);
    return { ok: true, exitCode: 0, pendingSave: null };
  }

  const idbTier = await perf.measure("idbRestoreMs", () =>
    tryRestoreDepsFromIndexedDb(wc, targetDir, depsHash)
  );
  if (idbTier === "snapshot") {
    perf.record("npmInstallMs", 0);
    return { ok: true, exitCode: 0, pendingSave: null };
  }

  onBeforeInstall();
  const exitCode = await perf.measure("npmInstallMs", runInstall);
  if (exitCode !== 0) {
    return { ok: false, exitCode, pendingSave: null };
  }

  const pendingSave = saveDepsToIndexedDb(wc, targetDir, depsHash);
  return { ok: true, exitCode: 0, pendingSave };
}

