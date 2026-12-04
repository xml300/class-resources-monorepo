import "../index.css";
import { createRoot, type Root } from "react-dom/client";
import type { MiniProjectDTO, ResourceFileDTO, ResourceWithDayDTO } from "@repo/shared";
import { ChallengeWorkspace } from "../components/ChallengeWorkspace";
import { CodeFolderWorkspace } from "../components/CodeFolderWorkspace";
import { ProjectWorkspace } from "../components/ProjectWorkspace";
import {
  bootSharedWebContainer,
  getWebContainer,
  isWebContainerSupported,
  runChallengeInWebContainer,
  type RunChallengeOptions,
} from "../lib/webcontainerRunner";
import * as projectWc from "../lib/projectWebContainer";
import {
  clearPerfRecords,
  getLastPerfRecord,
  type PerfRecord,
} from "../lib/webcontainerPerf";

interface FrameLongTaskReport {
  durationMs: number;
  frameCount: number;
  maxFrameGapMs: number;
  p95FrameGapMs: number;
  longTaskCount: number;
  totalBlockingTimeMs: number;
  maxLongTaskMs: number;
}

let reactRoot: Root | null = null;

function getRoot(): Root {
  const el = document.getElementById("bench-root");
  if (!el) throw new Error("Missing #bench-root");
  if (!reactRoot) {
    reactRoot = createRoot(el);
  }
  return reactRoot;
}

let activeMonitor: {
  stop: () => FrameLongTaskReport;
} | null = null;

function startFrameAndLongTaskMonitor(): void {
  if (activeMonitor) {
    activeMonitor.stop();
    activeMonitor = null;
  }

  const startedAt = performance.now();
  const frameGaps: number[] = [];
  let lastFrameTs = startedAt;
  let rafId = 0;
  let stopped = false;

  const longTasks: number[] = [];
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks.push(entry.duration);
      }
    });
    observer.observe({ entryTypes: ["longtask"] });
  } catch {
    observer = null;
  }

  const tick = (now: number) => {
    if (stopped) return;
    frameGaps.push(now - lastFrameTs);
    lastFrameTs = now;
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  activeMonitor = {
    stop(): FrameLongTaskReport {
      stopped = true;
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
      const sortedGaps = [...frameGaps].sort((a, b) => a - b);
      const maxFrameGapMs =
        sortedGaps.length > 0
          ? Math.round(sortedGaps[sortedGaps.length - 1] * 100) / 100
          : 0;
      const p95Idx = Math.min(
        sortedGaps.length - 1,
        Math.floor(sortedGaps.length * 0.95)
      );
      const p95FrameGapMs =
        sortedGaps.length > 0 ? Math.round(sortedGaps[p95Idx] * 100) / 100 : 0;
      const totalBlockingTimeMs =
        Math.round(
          longTasks.reduce((sum, d) => sum + Math.max(0, d - 50), 0) * 100
        ) / 100;
      const maxLongTaskMs =
        longTasks.length > 0
          ? Math.round(Math.max(...longTasks) * 100) / 100
          : 0;

      return {
        durationMs,
        frameCount: frameGaps.length,
        maxFrameGapMs,
        p95FrameGapMs,
        longTaskCount: longTasks.length,
        totalBlockingTimeMs,
        maxLongTaskMs,
      };
    },
  };
}

function stopFrameAndLongTaskMonitor(): FrameLongTaskReport {
  if (!activeMonitor) {
    return {
      durationMs: 0,
      frameCount: 0,
      maxFrameGapMs: 0,
      p95FrameGapMs: 0,
      longTaskCount: 0,
      totalBlockingTimeMs: 0,
      maxLongTaskMs: 0,
    };
  }
  const rep = activeMonitor.stop();
  activeMonitor = null;
  return rep;
}

const benchApi = {
  isSupported() {
    return isWebContainerSupported();
  },

  clearPerf() {
    clearPerfRecords();
  },

  async bootOnly(): Promise<{ durationMs: number; perf: PerfRecord | null }> {
    const t0 = performance.now();
    await bootSharedWebContainer();
    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      perf: getLastPerfRecord("boot"),
    };
  },

  async bootAndWorker(): Promise<{ durationMs: number; perf: PerfRecord | null }> {
    const t0 = performance.now();
    await getWebContainer();
    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      perf: getLastPerfRecord("boot"),
    };
  },

  async runChallenge(
    opts: Omit<RunChallengeOptions, "onStatus" | "onOutputChunk">
  ) {
    const t0 = performance.now();
    const result = await runChallengeInWebContainer(opts);
    return {
      wallMs: Math.round((performance.now() - t0) * 100) / 100,
      result,
      perf: getLastPerfRecord("challenge"),
    };
  },

  async runProjectOneShot(
    files: Array<{ path: string; content: string }>,
    runCommand: string
  ): Promise<{
    durationMs: number;
    exitCode: number;
    output: string;
    perf: PerfRecord | null;
  }> {
    const t0 = performance.now();
    let output = "";
    let exitCode = -1;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      void projectWc
        .runProjectInWebContainer(files, runCommand, {
          onPhaseChange: (phase, detail) => {
            if (phase === "error" && !settled && exitCode === -1) {
              // Wait for onExit to resolve unless runProjectInWebContainer throws
              void detail;
            }
          },
          onOutput: (chunk) => {
            output += chunk;
          },
          onServerReady: () => {},
          onExit: (code) => {
            if (!settled) {
              settled = true;
              exitCode = code;
              resolve();
            }
          },
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
    });

    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      exitCode,
      output,
      perf: getLastPerfRecord("project"),
    };
  },

  async runProjectServer(
    files: Array<{ path: string; content: string }>,
    runCommand: string
  ): Promise<{
    durationMs: number;
    port: number;
    url: string;
    output: string;
    perf: PerfRecord | null;
  }> {
    const t0 = performance.now();
    let output = "";

    const serverInfo = await new Promise<{ port: number; url: string }>(
      (resolve, reject) => {
        let settled = false;
        void projectWc
          .runProjectInWebContainer(files, runCommand, {
            onPhaseChange: () => {},
            onOutput: (chunk) => {
              output += chunk;
            },
            onServerReady: (url, port) => {
              if (!settled) {
                settled = true;
                resolve({ url, port });
              }
            },
            onExit: (code) => {
              if (!settled) {
                settled = true;
                reject(
                  new Error(
                    `Server exited prematurely with code ${code}. Output:\n${output}`
                  )
                );
              }
            },
          })
          .catch((err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          });
      }
    );

    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      port: serverInfo.port,
      url: serverInfo.url,
      output,
      perf: getLastPerfRecord("project"),
    };
  },

  async stopProject() {
    await projectWc.stopProjectExecution();
  },

  async runCommand(
    files: Array<{ path: string; content: string }>,
    commandLine: string
  ) {
    const t0 = performance.now();
    let output = "";
    const res = await projectWc.runCommandInProjectWebContainer(
      files,
      commandLine,
      (chunk) => {
        output += chunk;
      }
    );
    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      exitCode: res.exitCode,
      updatedPackageJson: res.updatedPackageJson,
      output,
      perf: getLastPerfRecord("command"),
    };
  },

  async keystrokeSyncBurst(
    files: Array<{ path: string; content: string }>,
    targetPath: string,
    count: number,
    intervalMs: number
  ) {
    // Ensure mounted first
    await projectWc.runCommandInProjectWebContainer(files, "true", () => {});

    const t0 = performance.now();
    const promises: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      promises.push(projectWc.updateMountedProjectFile(targetPath, `edit-${i}`));
      if (intervalMs > 0 && i < count - 1) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    const dispatchLoopMs = Math.round((performance.now() - t0) * 100) / 100;

    await Promise.all(promises);
    const flushKey = "flushPendingProjectWrites";
    const maybeFlush = (projectWc as Record<string, unknown>)[flushKey];
    if (typeof maybeFlush === "function") {
      await (maybeFlush as () => Promise<void>)();
    }
    const settleMs = Math.round((performance.now() - t0) * 100) / 100;

    const wc = await bootSharedWebContainer();
    const finalContent = await wc.fs.readFile(
      `project/${targetPath}`,
      "utf-8"
    );

    return {
      dispatchLoopMs,
      settleMs,
      finalContent,
    };
  },

  async sendApiRequest(req: projectWc.ApiPreviewRequest) {
    const t0 = performance.now();
    const response = await projectWc.sendApiRequestInWebContainer(req);
    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      response,
      perf: getLastPerfRecord("api"),
    };
  },

  async sendApiBurst(reqs: projectWc.ApiPreviewRequest[]) {
    const t0 = performance.now();
    const responses = await Promise.all(
      reqs.map((r) => projectWc.sendApiRequestInWebContainer(r))
    );
    return {
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      responses,
    };
  },

  mountChallengeWorkspace(markdown: string, title = "Bench Challenge") {
    localStorage.clear();
    const root = getRoot();
    root.render(
      <ChallengeWorkspace
        resourceId="bench-resource"
        sectionId="bench-section"
        title={title}
        markdown={markdown}
        isCompleted={false}
        onPassed={() => {}}
      />
    );
  },

  mountCodeFolderWorkspace(
    files: Array<{ path: string; content: string; language?: string | null }>,
    runCommand: string | null = "node index.js"
  ) {
    localStorage.clear();
    const now = new Date().toISOString();
    const resourceId = "bench-code-folder";
    const dtoFiles: ResourceFileDTO[] = files.map((f, idx) => ({
      id: `f-${idx}`,
      resourceId,
      path: f.path,
      content: f.content,
      language: f.language ?? null,
      sizeBytes: f.content.length,
      createdAt: now,
      updatedAt: now,
    }));
    const resource: ResourceWithDayDTO = {
      id: resourceId,
      dayId: "bench-day",
      title: "Bench Code Folder",
      description: "Benchmark code folder",
      type: "CODE",
      url: null,
      content: null,
      language: null,
      filename: null,
      runCommand,
      files: dtoFiles,
      fileCount: dtoFiles.length,
      order: 0,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
      day: { id: "bench-day", dayNumber: 1, title: "Day 1" },
    };

    const root = getRoot();
    root.render(<CodeFolderWorkspace resource={resource} files={dtoFiles} />);
  },

  mountProjectWorkspace(title = "Node Bench Project") {
    localStorage.clear();
    const now = new Date().toISOString();
    const project: MiniProjectDTO = {
      id: "bench-project",
      title,
      summary: "Benchmark CLI node project",
      instructions: "# Benchmark\nRun the project.",
      milestones: [],
      starterRepoUrl: null,
      demoUrl: null,
      specUrl: null,
      solutionUrl: null,
      attachmentUrl: null,
      dayId: "bench-day",
      day: { id: "bench-day", dayNumber: 1, title: "Day 1" },
      difficulty: "BEGINNER",
      estimatedMinutes: 10,
      tags: ["node"],
      dueDate: null,
      order: 0,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const root = getRoot();
    root.render(
      <ProjectWorkspace
        project={project}
        refreshingInstructions={false}
        onRefreshInstructions={() => {}}
      />
    );
  },

  unmountWorkspace() {
    if (reactRoot) {
      reactRoot.unmount();
      reactRoot = null;
    }
  },

  startFrameAndLongTaskMonitor,
  stopFrameAndLongTaskMonitor,
};

declare global {
  interface Window {
    __WC_BENCH__: typeof benchApi;
  }
}

window.__WC_BENCH__ = benchApi;
