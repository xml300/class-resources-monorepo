import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { detectApiEndpoints, isLikelyApiProject } from "../lib/apiDetector";
import {
  runProjectInWebContainer,
  stopProjectExecution,
  warmProjectWebContainer,
  type ProjectRunnerPhase,
} from "../lib/projectWebContainer";
import { isWebContainerSupported } from "../lib/webcontainerRunner";
import { useBatchedConsole } from "../lib/useBatchedConsole";
import type { ActiveServerInfo } from "../components/ApiPreviewPanel";

interface RunnerFile {
  path: string;
  content: string;
}

export interface UseProjectRunnerOptions {
  contextKey: string;
  files: RunnerFile[];
  onServerReady?: (server: ActiveServerInfo, isFirst: boolean, likelyApi: boolean) => void;
}

/** Shared WebContainer project runner lifecycle, console output, server list, and debounced API metadata. */
export function useProjectRunner({ contextKey, files, onServerReady }: UseProjectRunnerOptions) {
  const [phase, setPhase] = useState<ProjectRunnerPhase>("idle");
  const [phaseDetail, setPhaseDetail] = useState("");
  const { output: consoleOutput, append: appendConsole, clear: clearConsole } = useBatchedConsole();
  const [servers, setServers] = useState<ActiveServerInfo[]>([]);
  const [selectedPort, setSelectedPort] = useState<number | null>(null);
  const [previewKey, setPreviewKey] = useState(0);

  const consoleRef = useRef<HTMLDivElement | null>(null);
  const wcSupport = useMemo(() => isWebContainerSupported(), []);

  // Debounced API endpoint detection
  const [apiMeta, setApiMeta] = useState(() => {
    const endpoints = detectApiEndpoints(files);
    return { endpoints, likelyApi: endpoints.length > 0 || isLikelyApiProject(files) };
  });
  const didInitRef = useRef(false);
  const lastCtxRef = useRef(contextKey);

  useEffect(() => {
    if (!didInitRef.current) {
      didInitRef.current = true;
      return;
    }
    const recompute = () => {
      const endpoints = detectApiEndpoints(files);
      setApiMeta({ endpoints, likelyApi: endpoints.length > 0 || isLikelyApiProject(files) });
    };
    if (lastCtxRef.current !== contextKey) {
      lastCtxRef.current = contextKey;
      recompute();
      return;
    }
    const timer = window.setTimeout(recompute, 250);
    return () => window.clearTimeout(timer);
  }, [contextKey, files]);

  // Warm WebContainer on context change & stop on unmount
  useEffect(() => {
    if (!wcSupport.supported || files.length === 0) return;
    warmProjectWebContainer(files);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, wcSupport.supported]);

  useEffect(() => () => { void stopProjectExecution(); }, [contextKey]);

  // Auto-scroll console
  useEffect(() => {
    if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
  }, [consoleOutput]);

  const apiMetaRef = useRef(apiMeta);
  apiMetaRef.current = apiMeta;
  const onServerReadyRef = useRef(onServerReady);
  onServerReadyRef.current = onServerReady;

  const resetRunnerState = useCallback(() => {
    setPhase("idle");
    setPhaseDetail("");
    clearConsole();
    setServers([]);
    setSelectedPort(null);
  }, [clearConsole]);

  const run = useCallback(
    async (runFiles: RunnerFile[], command: string) => {
      if (!wcSupport.supported) return;
      clearConsole();
      setServers([]);
      setSelectedPort(null);
      setPhase("booting");
      setPhaseDetail("Preparing WebContainer...");

      try {
        await runProjectInWebContainer(runFiles, command, {
          onPhaseChange: (p, detail) => {
            setPhase(p);
            setPhaseDetail(detail ?? "");
          },
          onOutput: appendConsole,
          onServerReady: (url, port) => {
            let isFirst = false;
            setServers((prev) => {
              isFirst = prev.length === 0;
              const filtered = prev.filter((s) => s.port !== port);
              return [...filtered, { url, port }];
            });
            setSelectedPort((prev) => prev ?? port);
            setPreviewKey((k) => k + 1);
            onServerReadyRef.current?.({ url, port }, isFirst, apiMetaRef.current.likelyApi);
          },
          onExit: () => {},
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setPhase("error");
        setPhaseDetail(message);
        appendConsole(`\n[WebContainer Error] ${message}\n`);
      }
    },
    [wcSupport.supported, clearConsole, appendConsole]
  );

  const stop = useCallback(async () => {
    await stopProjectExecution();
    setPhase("idle");
    setPhaseDetail("Stopped");
    setServers([]);
    setSelectedPort(null);
  }, []);

  const isBusy = phase === "booting" || phase === "mounting" || phase === "installing";
  const isRunning = isBusy || phase === "running" || phase === "server-ready";
  const activeServer = servers.find((s) => s.port === selectedPort) ?? servers[0] ?? null;

  return {
    wcSupport,
    phase,
    phaseDetail,
    isBusy,
    isRunning,
    consoleOutput,
    appendConsole,
    clearConsole,
    consoleRef,
    servers,
    selectedPort,
    setSelectedPort,
    activeServer,
    previewKey,
    bumpPreviewKey: () => setPreviewKey((k) => k + 1),
    apiMeta,
    run,
    stop,
    resetRunnerState,
  };
}
