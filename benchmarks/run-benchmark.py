#!/usr/bin/env python3
"""
Real-browser WebContainer benchmark suite using Playwright + Google Chrome + CDP.
Includes unthrottled and CDP-throttled (Slow-4G / Fast-3G) scenarios, phase breakdowns,
correctness assertions, and baseline comparison.
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import http.server
import json
import math
import os
import shutil
import socketserver
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from playwright.sync_api import Browser, BrowserContext, CDPSession, Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST_BENCH_DIR = REPO_ROOT / "benchmarks" / "dist-bench"
VITE_BENCH_CONFIG = REPO_ROOT / "benchmarks" / "vite.bench.config.ts"
CHROME_PATH = "/usr/bin/google-chrome"
VITE_PORT = 5179
BENCH_URL = f"http://127.0.0.1:{VITE_PORT}/benchmark.html"

THROTTLE_PROFILES = {
    "slow_4g": {
        "offline": False,
        "latency": 150,
        "downloadThroughput": int(1.6 * 1024 * 1024 / 8),
        "uploadThroughput": int(750 * 1024 / 8),
    },
    "fast_3g": {
        "offline": False,
        "latency": 400,
        "downloadThroughput": int(750 * 1024 / 8),
        "uploadThroughput": int(250 * 1024 / 8),
    },
}


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    if len(s) == 1:
        return round(s[0], 2)
    k = (len(s) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return round(s[int(k)], 2)
    return round(s[f] + (s[c] - s[f]) * (k - f), 2)


def summarize(values: list[float], extra: dict[str, Any] | None = None) -> dict[str, Any]:
    s = sorted(values)
    out: dict[str, Any] = {
        "n": len(values),
        "p50Ms": percentile(s, 50),
        "p95Ms": percentile(s, 95),
        "minMs": round(min(s), 2) if s else 0.0,
        "maxMs": round(max(s), 2) if s else 0.0,
        "meanMs": round(statistics.mean(s), 2) if s else 0.0,
        "samplesMs": [round(v, 2) for v in values],
    }
    if extra:
        out.update(extra)
    return out


class CdpNetworkController:
    """
    Attaches CDP Network listeners / emulation to the top-level Page AND all child
    OOPIF iframes, dedicated workers, and service workers using Target.attachToTarget(flatten=False).
    """

    def __init__(
        self,
        browser: Browser,
        context: BrowserContext,
        page: Page,
        throttle_profile: dict[str, Any] | None = None,
        collect_origins: bool = False,
    ) -> None:
        self.browser = browser
        self.context = context
        self.page = page
        self.throttle_profile = throttle_profile
        self.collect_origins = collect_origins
        self.origins: set[str] = set()
        self.network_events_count = 0
        self.attached_target_types: list[str] = []
        self._msg_id = 100
        self._attached_tids: set[str] = set()
        self._sessions: set[str] = set()
        self.b_cdp: CDPSession | None = None
        self.p_cdp: CDPSession | None = None

    def start(self) -> None:
        self.p_cdp = self.context.new_cdp_session(self.page)
        self.p_cdp.send("Network.enable", {})
        if self.throttle_profile:
            self.p_cdp.send("Network.emulateNetworkConditions", self.throttle_profile)
        if self.collect_origins:
            self.p_cdp.on("Network.requestWillBeSent", self._on_request_event)

        self.b_cdp = self.browser.new_browser_cdp_session()
        self.b_cdp.on("Target.targetCreated", self._on_target_event)
        self.b_cdp.on("Target.targetInfoChanged", self._on_target_event)
        self.b_cdp.on("Target.receivedMessageFromTarget", self._on_target_message)
        self.b_cdp.send("Target.setDiscoverTargets", {"discover": True})

        targets = self.b_cdp.send("Target.getTargets", {}).get("targetInfos", [])
        for info in targets:
            self._maybe_attach(info)

    def _next_id(self) -> int:
        self._msg_id += 1
        return self._msg_id

    def _on_request_event(self, event: dict[str, Any]) -> None:
        self.network_events_count += 1
        if not self.collect_origins:
            return
        url = event.get("request", {}).get("url", "")
        if url.startswith("http://") or url.startswith("https://"):
            parsed = urlparse(url)
            if parsed.hostname not in {"127.0.0.1", "localhost"}:
                self.origins.add(f"{parsed.scheme}://{parsed.netloc}")

    def _on_target_event(self, event: dict[str, Any]) -> None:
        info = event.get("targetInfo")
        if info:
            self._maybe_attach(info)

    def _on_target_message(self, event: dict[str, Any]) -> None:
        raw = event.get("message")
        if not raw:
            return
        try:
            msg = json.loads(raw)
        except Exception:
            return
        if msg.get("method") == "Network.requestWillBeSent":
            self._on_request_event(msg.get("params", {}))

    def _send_to_session(self, session_id: str, method: str, params: dict[str, Any]) -> None:
        if not self.b_cdp:
            return
        try:
            self.b_cdp.send(
                "Target.sendMessageToTarget",
                {
                    "sessionId": session_id,
                    "message": json.dumps(
                        {"id": self._next_id(), "method": method, "params": params}
                    ),
                },
            )
        except Exception:
            pass

    def _maybe_attach(self, info: dict[str, Any]) -> None:
        if not self.b_cdp:
            return
        tid = info.get("targetId")
        ttype = info.get("type", "")
        if not tid or tid in self._attached_tids:
            return
        if ttype not in {"page", "iframe", "worker", "service_worker", "shared_worker"}:
            return
        self._attached_tids.add(tid)
        self.attached_target_types.append(f"{ttype}:{info.get('url', '')[:60]}")
        try:
            res = self.b_cdp.send(
                "Target.attachToTarget", {"targetId": tid, "flatten": False}
            )
            sid = res.get("sessionId")
            if sid and sid not in self._sessions:
                self._sessions.add(sid)
                self._send_to_session(sid, "Network.enable", {})
                if self.throttle_profile:
                    self._send_to_session(
                        sid, "Network.emulateNetworkConditions", self.throttle_profile
                    )
        except Exception:
            pass

    def stop(self) -> None:
        try:
            if self.b_cdp:
                self.b_cdp.detach()
        except Exception:
            pass
        try:
            if self.p_cdp:
                self.p_cdp.detach()
        except Exception:
            pass


def attach_persistent_cdp_throttle(
    ctx: BrowserContext, page: Page, throttle_profile: dict[str, Any]
) -> None:
    """
    Attaches CDP Network throttling to a page inside launch_persistent_context (where
    browser.new_browser_cdp_session is unavailable), including OOPIF frames and child workers.
    """
    msg_counter = [100]
    seen_frames: set[Any] = set()

    def setup_cdp(cdp: CDPSession) -> None:
        cdp.send("Network.enable", {})
        cdp.send("Network.emulateNetworkConditions", throttle_profile)

        def on_attached(ev: dict[str, Any]) -> None:
            sid = ev.get("sessionId")
            if not sid:
                return
            for method, params in (
                ("Network.enable", {}),
                ("Network.emulateNetworkConditions", throttle_profile),
                ("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": False, "flatten": False}),
            ):
                msg_counter[0] += 1
                try:
                    cdp.send(
                        "Target.sendMessageToTarget",
                        {
                            "sessionId": sid,
                            "message": json.dumps(
                                {"id": msg_counter[0], "method": method, "params": params}
                            ),
                        },
                    )
                except Exception:
                    pass

        cdp.on("Target.attachedToTarget", on_attached)
        try:
            cdp.send(
                "Target.setAutoAttach",
                {"autoAttach": True, "waitForDebuggerOnStart": False, "flatten": False},
            )
        except Exception:
            pass

    p_cdp = ctx.new_cdp_session(page)
    setup_cdp(p_cdp)

    def on_frame(frame: Any) -> None:
        if frame in seen_frames:
            return
        seen_frames.add(frame)
        try:
            fcdp = ctx.new_cdp_session(frame)
            setup_cdp(fcdp)
        except Exception:
            pass

    page.on("frameattached", on_frame)
    page.on("framenavigated", on_frame)


class _BenchRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if self.path.startswith("/assets/"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        pass


class _ReusableTCPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def build_bench_bundle() -> None:
    print("Building benchmark harness bundle (benchmarks/dist-bench)...", flush=True)
    subprocess.run(
        ["npx", "vite", "build", "--config", str(VITE_BENCH_CONFIG)],
        cwd=str(REPO_ROOT),
        check=True,
    )


def start_bench_server() -> _ReusableTCPServer:
    handler = functools.partial(_BenchRequestHandler, directory=str(DIST_BENCH_DIR))
    server = _ReusableTCPServer(("127.0.0.1", VITE_PORT), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def stop_bench_server(server: _ReusableTCPServer) -> None:
    try:
        server.shutdown()
        server.server_close()
    except Exception:
        pass


def open_bench_page(
    browser: Browser,
    throttle_name: str | None = None,
    collect_origins: bool = False,
) -> tuple[BrowserContext, Page, CdpNetworkController]:
    ctx = browser.new_context()
    page = ctx.new_page()
    if throttle_name:
        page.set_default_timeout(180_000)
    profile = THROTTLE_PROFILES[throttle_name] if throttle_name else None
    ctrl = CdpNetworkController(
        browser, ctx, page, throttle_profile=profile, collect_origins=collect_origins
    )
    ctrl.start()
    page.goto(BENCH_URL, wait_until="domcontentloaded", timeout=180_000)
    page.wait_for_function("() => Boolean(window.__WC_BENCH__)", timeout=60_000)
    sup = page.evaluate("() => window.__WC_BENCH__.isSupported()")
    if not sup.get("supported"):
        raise RuntimeError(f"WebContainer unsupported in Chromium: {sup}")
    return ctx, page, ctrl


def make_project_files(num_files: int, edit_version: int = 0) -> tuple[list[dict[str, str]], str]:
    files: list[dict[str, str]] = []
    # Leave room for package.json and index.js
    fixture_count = max(1, num_files - 2)
    total_bytes = 0
    for i in range(fixture_count):
        folder = f"data/g_{i % 5}/sub_{i % 3}"
        path = f"{folder}/item_{i}.txt"
        val = f"payload-{i}-v{edit_version if i == 0 else 0}-" + ("x" * 64)
        total_bytes += len(val.encode("utf-8"))
        files.append({"path": path, "content": val})

    expected_checksum = f"SUM:{fixture_count}:{total_bytes}"
    index_js = """
import fs from "node:fs";
import path from "node:path";

let count = 0;
let totalBytes = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".txt")) {
      count += 1;
      totalBytes += fs.statSync(full).size;
    }
  }
}

walk("data");
console.log(`SUM:${count}:${totalBytes}`);
""".strip()

    files.append(
        {
            "path": "package.json",
            "content": json.dumps(
                {"name": "bench-proj", "private": True, "type": "module"}
            ),
        }
    )
    files.append({"path": "index.js", "content": index_js})
    return files, expected_checksum


def make_express_files(version_tag: int = 1) -> list[dict[str, str]]:
    return [
        {
            "path": "package.json",
            "content": json.dumps(
                {
                    "name": "bench-express",
                    "version": "1.0.0",
                    "type": "module",
                    "scripts": {"start": "node server.js"},
                    "dependencies": {"express": "^4.21.0"},
                },
                indent=2,
            ),
        },
        {
            "path": "server.js",
            "content": f"""
import express from "express";

const app = express();
app.use(express.json());

app.get("/api/health", (_req, res) => {{
  res.json({{ status: "ok", version: {version_tag} }});
}});

app.post("/api/echo", (req, res) => {{
  res.json({{ echoed: req.body, version: {version_tag} }});
}});

const port = Number(process.env.PORT || 3100);
app.listen(port, () => {{
  console.log("Express listening on", port);
}});
""".strip(),
        },
    ]


def make_static_files(tag: str = "v1") -> list[dict[str, str]]:
    return [
        {
            "path": "index.html",
            "content": f"<!doctype html><html><head><title>Bench Static {tag}</title></head><body><h1>Static {tag}</h1></body></html>",
        },
        {"path": "styles.css", "content": "body { color: white; background: black; }"},
        {"path": "app.js", "content": f"window.__TAG = {json.dumps(tag)};"},
    ]


def make_challenge_multifile(num_fixtures: int, seq: int) -> tuple[str, list[dict[str, str]], str]:
    files: list[dict[str, str]] = [
        {
            "path": "lib/helper.mjs",
            "content": "export function combine(a, b) { return `${a}:${b}`; }\n",
        },
        {
            "path": "dir_0/mutable.txt",
            "content": "CLEAN",
        },
    ]
    total_len = len("CLEAN")
    for i in range(max(0, num_fixtures - 2)):
        content = f"fixture-{i}-" + ("a" * 32)
        total_len += len(content)
        files.append({"path": f"dir_{i % 4}/sub_{i % 3}/f_{i}.txt", "content": content})

    code = f"""
import fs from "node:fs";
import path from "node:path";
import {{ combine }} from "./lib/helper.mjs";

const before = fs.readFileSync("dir_0/mutable.txt", "utf8");
if (before !== "CLEAN") {{
  throw new Error("Fixture isolation broken: got " + before);
}}
fs.writeFileSync("dir_0/mutable.txt", "DIRTY");

let len = 0;
function walk(d) {{
  for (const e of fs.readdirSync(d, {{ withFileTypes: true }})) {{
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".txt")) len += fs.readFileSync(p, "utf8").length;
  }}
}}
for (const e of fs.readdirSync(".")) {{
  if (e.startsWith("dir_") && fs.statSync(e).isDirectory()) walk(e);
}}
console.log(combine("ISO_{seq}", String(len)));
""".strip()
    expected = f"ISO_{seq}:{total_len + 0}"  # note: DIRTY has same length 5 as CLEAN!
    return code, files, expected


# ---------------------------------------------------------------------------
# Benchmark Suites
# ---------------------------------------------------------------------------

def run_suite_boot(p: Any, results: dict[str, Any], origins_out: set[str]) -> None:
    print("\n=== Suite A: Boot & Pre-Warming ===", flush=True)

    # 1. Cold boot + hot worker unthrottled (2 fresh contexts)
    cold_boot_ms: list[float] = []
    worker_ready_ms: list[float] = []
    boot_phases_sample: dict[str, Any] = {}
    for i in range(2):
        b = p.chromium.launch(
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            ctx, page, ctrl = open_bench_page(b, collect_origins=(i == 0))
            res_boot = page.evaluate("() => window.__WC_BENCH__.bootOnly()")
            cold_boot_ms.append(res_boot["durationMs"])
            res_worker = page.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            worker_ready_ms.append(res_worker["durationMs"])
            if i == 0:
                boot_phases_sample = res_worker.get("perf") or {}
                origins_out.update(ctrl.origins)
            ctrl.stop()
            ctx.close()
        finally:
            b.close()

    results["boot.cold.unthrottled"] = summarize(cold_boot_ms)
    results["boot.worker_ready.unthrottled"] = summarize(
        worker_ready_ms, {"phasesSample": boot_phases_sample}
    )
    print(f"  boot.cold.unthrottled: p50={results['boot.cold.unthrottled']['p50Ms']}ms", flush=True)
    print(f"  boot.worker_ready.unthrottled: p50={results['boot.worker_ready.unthrottled']['p50Ms']}ms", flush=True)

    # 2. Warm cache reload unthrottled (persistent profile)
    prof_dir = tempfile.mkdtemp(prefix="wc-prof-boot-")
    try:
        ctx = p.chromium.launch_persistent_context(
            prof_dir,
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            # Prime HTTP/SW cache
            page1 = ctx.new_page()
            page1.goto(BENCH_URL, wait_until="domcontentloaded")
            page1.wait_for_function("() => Boolean(window.__WC_BENCH__)")
            page1.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            page1.close()

            warm_boot_ms: list[float] = []
            warm_worker_ms: list[float] = []
            for _ in range(2):
                pg = ctx.new_page()
                pg.goto(BENCH_URL, wait_until="domcontentloaded")
                pg.wait_for_function("() => Boolean(window.__WC_BENCH__)")
                r1 = pg.evaluate("() => window.__WC_BENCH__.bootOnly()")
                r2 = pg.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
                warm_boot_ms.append(r1["durationMs"])
                warm_worker_ms.append(r2["durationMs"])
                pg.close()
            results["boot.warm_cache.unthrottled"] = summarize(warm_boot_ms)
            results["boot.warm_cache_worker.unthrottled"] = summarize(warm_worker_ms)
            print(f"  boot.warm_cache.unthrottled: p50={results['boot.warm_cache.unthrottled']['p50Ms']}ms", flush=True)
        finally:
            ctx.close()
    finally:
        shutil.rmtree(prof_dir, ignore_errors=True)

    # 3. TTIR (Time to Interactive Runner) after 1500ms student reading delay
    # Use a warm-cache persistent profile per workspace so browser assets are cached as in real sessions
    def measure_ttir(name: str, setup_fn: Callable[[Page], None], trigger_and_wait_fn: Callable[[Page], None]) -> None:
        ttir_prof = tempfile.mkdtemp(prefix="wc-prof-ttir-")
        try:
            ctx = p.chromium.launch_persistent_context(
                ttir_prof,
                executable_path=CHROME_PATH,
                headless=True,
                args=["--no-sandbox", "--disable-dev-shm-usage"],
            )
            try:
                # Prime HTTP cache for stackblitz assets
                prime = ctx.new_page()
                prime.goto(BENCH_URL, wait_until="domcontentloaded")
                prime.wait_for_function("() => Boolean(window.__WC_BENCH__)")
                prime.evaluate("() => window.__WC_BENCH__.bootOnly()")
                prime.close()

                pg = ctx.new_page()
                pg.goto(BENCH_URL, wait_until="domcontentloaded")
                pg.wait_for_function("() => Boolean(window.__WC_BENCH__)")
                setup_fn(pg)
                pg.wait_for_timeout(1500)
                t0 = time.perf_counter()
                trigger_and_wait_fn(pg)
                elapsed = (time.perf_counter() - t0) * 1000.0
                results[name] = summarize([elapsed])
                print(f"  {name}: {round(elapsed, 2)}ms", flush=True)
                pg.close()
            finally:
                ctx.close()
        finally:
            shutil.rmtree(ttir_prof, ignore_errors=True)

    challenge_md = (
        "Print TTIR marker.\n\n"
        "```js starter\n"
        "console.log('TTIR_' + 'CHALLENGE_OK');\n"
        "```\n"
    )
    measure_ttir(
        "ttir.challenge_1500ms",
        lambda pg: pg.evaluate("(md) => window.__WC_BENCH__.mountChallengeWorkspace(md)", challenge_md),
        lambda pg: (
            pg.locator("button:has-text('Run')").first.click(timeout=30000),
            pg.wait_for_function(
                "() => document.body.innerText.includes('TTIR_CHALLENGE_OK')",
                timeout=30000,
            ),
        ),
    )

    cf_files = [
        {"path": "package.json", "content": json.dumps({"name": "cf-ttir", "type": "module"})},
        {"path": "index.js", "content": "console.log('TTIR_' + 'CODE_FOLDER_OK');\n"},
    ]
    measure_ttir(
        "ttir.code_folder_1500ms",
        lambda pg: pg.evaluate("(f) => window.__WC_BENCH__.mountCodeFolderWorkspace(f, 'node index.js')", cf_files),
        lambda pg: (
            pg.locator("button:has-text('Run in Browser')").click(timeout=30000),
            pg.wait_for_function(
                "() => document.body.innerText.includes('TTIR_CODE_FOLDER_OK')",
                timeout=30000,
            ),
        ),
    )

    measure_ttir(
        "ttir.project_1500ms",
        lambda pg: pg.evaluate("() => window.__WC_BENCH__.mountProjectWorkspace('Node Bench Project')"),
        lambda pg: (
            pg.locator("button:has-text('Run')").first.click(timeout=30000),
            pg.wait_for_function(
                "() => document.body.innerText.includes('[Process exited with code 0]')",
                timeout=30000,
            ),
        ),
    )


def run_suite_throttled(p: Any, results: dict[str, Any]) -> None:
    print("\n=== Suite A2/B2/C2: Throttled Network Tests (Slow-4G & Fast-3G) ===", flush=True)

    for profile_name in ("slow_4g", "fast_3g"):
        b = p.chromium.launch(
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            ctx, page, ctrl = open_bench_page(b, throttle_name=profile_name)
            r_boot = page.evaluate("() => window.__WC_BENCH__.bootOnly()")
            r_worker = page.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            key = "4g" if profile_name == "slow_4g" else "3g"
            results[f"boot.cold.throttled_{key}"] = summarize(
                [r_boot["durationMs"]],
                {
                    "workerReadyTotalMs": r_worker["durationMs"],
                    "attachedTargetsCount": len(ctrl.attached_target_types),
                    "networkEvents": ctrl.network_events_count,
                },
            )
            print(
                f"  boot.cold.throttled_{key}: {r_boot['durationMs']}ms "
                f"(worker ready: {r_worker['durationMs']}ms, targets={len(ctrl.attached_target_types)})",
                flush=True,
            )
            ctrl.stop()
            ctx.close()
        finally:
            b.close()

    # Warm-cache reload + npm install on Slow-4G (Challenge & Express Project)
    # 1. Warm cache reload boot on Slow-4G
    prof_dir = tempfile.mkdtemp(prefix="wc-prof-t4g-")
    try:
        ctx = p.chromium.launch_persistent_context(
            prof_dir,
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            pg1 = ctx.new_page()
            pg1.goto(BENCH_URL, wait_until="domcontentloaded")
            pg1.wait_for_function("() => Boolean(window.__WC_BENCH__)")
            pg1.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            pg1.close()

            pg2 = ctx.new_page()
            pg2.set_default_timeout(180_000)
            attach_persistent_cdp_throttle(ctx, pg2, THROTTLE_PROFILES["slow_4g"])

            pg2.goto(BENCH_URL, wait_until="domcontentloaded", timeout=180_000)
            pg2.wait_for_function("() => Boolean(window.__WC_BENCH__)", timeout=60_000)
            r_boot = pg2.evaluate("() => window.__WC_BENCH__.bootOnly()")
            r_worker = pg2.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            results["boot.warm_cache.throttled_4g"] = summarize(
                [r_boot["durationMs"]],
                {"workerReadyTotalMs": r_worker["durationMs"]},
            )
            print(f"  boot.warm_cache.throttled_4g: {r_boot['durationMs']}ms", flush=True)
            pg2.close()
        finally:
            ctx.close()
    finally:
        shutil.rmtree(prof_dir, ignore_errors=True)

    # 2. Challenge npm install Slow-4G cold + reload
    npm_pkg = json.dumps(
        {
            "name": "bench-ms",
            "private": True,
            "type": "module",
            "dependencies": {"ms": "^2.1.3"},
        }
    )
    ch_code = "import ms from 'ms';\nconsole.log(ms('2 days'));\n"

    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        ctx, page, ctrl = open_bench_page(b, throttle_name="slow_4g")
        page.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
        res = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": ch_code,
                "files": [{"path": "package.json", "content": npm_pkg}],
                "timeoutMs": 120000,
            },
        )
        assert res["result"]["passed"] and "172800000" in res["result"]["stdout"], res
        results["challenge.npm_install_cold_throttled_4g"] = summarize(
            [res["wallMs"]], {"phases": (res.get("perf") or {}).get("phases")}
        )
        print(f"  challenge.npm_install_cold_throttled_4g: {res['wallMs']}ms", flush=True)
        ctrl.stop()
        ctx.close()
    finally:
        b.close()

    # Challenge npm install reload Slow-4G (persistent profile with pre-installed run 1, then reload under Slow-4G)
    prof_ch = tempfile.mkdtemp(prefix="wc-prof-ch4g-")
    try:
        ctx = p.chromium.launch_persistent_context(
            prof_ch,
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            pg1 = ctx.new_page()
            pg1.goto(BENCH_URL, wait_until="domcontentloaded")
            pg1.wait_for_function("() => Boolean(window.__WC_BENCH__)")
            res1 = pg1.evaluate(
                "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                {
                    "mode": "run",
                    "entryFilename": "solution.js",
                    "code": ch_code,
                    "files": [{"path": "package.json", "content": npm_pkg}],
                    "timeoutMs": 120000,
                },
            )
            assert res1["result"]["passed"] and "172800000" in res1["result"]["stdout"], res1
            pg1.close()

            pg2 = ctx.new_page()
            pg2.set_default_timeout(180_000)
            attach_persistent_cdp_throttle(ctx, pg2, THROTTLE_PROFILES["slow_4g"])
            pg2.goto(BENCH_URL, wait_until="domcontentloaded", timeout=180_000)
            pg2.wait_for_function("() => Boolean(window.__WC_BENCH__)", timeout=60_000)
            pg2.evaluate("() => window.__WC_BENCH__.bootAndWorker()")
            res2 = pg2.evaluate(
                "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                {
                    "mode": "run",
                    "entryFilename": "solution.js",
                    "code": ch_code,
                    "files": [{"path": "package.json", "content": npm_pkg}],
                    "timeoutMs": 120000,
                },
            )
            assert res2["result"]["passed"] and "172800000" in res2["result"]["stdout"], res2
            results["challenge.npm_install_reload_throttled_4g"] = summarize(
                [res2["wallMs"]], {"phases": (res2.get("perf") or {}).get("phases")}
            )
            print(f"  challenge.npm_install_reload_throttled_4g: {res2['wallMs']}ms", flush=True)
            pg2.close()
        finally:
            ctx.close()
    finally:
        shutil.rmtree(prof_ch, ignore_errors=True)

    # 3. Express install + start Slow-4G cold + reload
    express_files = make_express_files(1)
    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        ctx, page, ctrl = open_bench_page(b, throttle_name="slow_4g")
        page.evaluate("() => window.__WC_BENCH__.bootOnly()")
        res = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
            [express_files, "npm start"],
        )
        api_res = page.evaluate(
            "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
            res["port"],
        )
        assert api_res["response"]["status"] == 200 and '"ok"' in api_res["response"]["body"], api_res
        results["project.express_install_and_start_cold_throttled_4g"] = summarize(
            [res["durationMs"]], {"phases": (res.get("perf") or {}).get("phases")}
        )
        print(f"  project.express_install_and_start_cold_throttled_4g: {res['durationMs']}ms", flush=True)
        page.evaluate("() => window.__WC_BENCH__.stopProject()")
        ctrl.stop()
        ctx.close()
    finally:
        b.close()

    prof_ex = tempfile.mkdtemp(prefix="wc-prof-ex4g-")
    try:
        ctx = p.chromium.launch_persistent_context(
            prof_ex,
            executable_path=CHROME_PATH,
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            pg1 = ctx.new_page()
            pg1.goto(BENCH_URL, wait_until="domcontentloaded")
            pg1.wait_for_function("() => Boolean(window.__WC_BENCH__)")
            res1 = pg1.evaluate(
                "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
                [express_files, "npm start"],
            )
            pg1.evaluate("() => window.__WC_BENCH__.stopProject()")
            pg1.close()

            pg2 = ctx.new_page()
            pg2.set_default_timeout(180_000)
            attach_persistent_cdp_throttle(ctx, pg2, THROTTLE_PROFILES["slow_4g"])
            pg2.goto(BENCH_URL, wait_until="domcontentloaded", timeout=180_000)
            pg2.wait_for_function("() => Boolean(window.__WC_BENCH__)", timeout=60_000)
            pg2.evaluate("() => window.__WC_BENCH__.bootOnly()")
            res2 = pg2.evaluate(
                "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
                [express_files, "npm start"],
            )
            api_res2 = pg2.evaluate(
                "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
                res2["port"],
            )
            assert api_res2["response"]["status"] == 200 and '"ok"' in api_res2["response"]["body"], api_res2
            results["project.express_reload_throttled_4g"] = summarize(
                [res2["durationMs"]], {"phases": (res2.get("perf") or {}).get("phases")}
            )
            print(f"  project.express_reload_throttled_4g: {res2['durationMs']}ms", flush=True)
            pg2.evaluate("() => window.__WC_BENCH__.stopProject()")
            pg2.close()
        finally:
            ctx.close()
    finally:
        shutil.rmtree(prof_ex, ignore_errors=True)


def run_suite_challenge(p: Any, results: dict[str, Any]) -> None:
    print("\n=== Suite B: Challenge Runner ===", flush=True)
    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        # 1. Cold first run
        ctx, page, ctrl = open_bench_page(b)
        r_cold = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": "console.log('COLD_OK');\n",
                "files": [],
            },
        )
        assert r_cold["result"]["passed"] and "COLD_OK" in r_cold["result"]["stdout"], r_cold
        results["challenge.cold_first_run"] = summarize(
            [r_cold["wallMs"]], {"phases": (r_cold.get("perf") or {}).get("phases")}
        )
        print(f"  challenge.cold_first_run: {r_cold['wallMs']}ms", flush=True)

        # 2. Warm single-file run (N=10)
        single_code = """
import fs from "node:fs";
import crypto from "node:crypto";
fs.writeFileSync("tmp.txt", process.argv.slice(2).join("|"));
const data = fs.readFileSync("tmp.txt", "utf8");
const hash = crypto.createHash("sha256").update(data).digest("hex").slice(0, 12);
console.log(data + "#" + hash);
""".strip()
        expected_hash = hashlib.sha256(b"alpha|hello world|42").hexdigest()[:12]
        expected_line = f"alpha|hello world|42#{expected_hash}"
        warm_single_ms: list[float] = []
        single_phases: dict[str, Any] = {}
        for i in range(10):
            r = page.evaluate(
                "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                {
                    "mode": "run",
                    "entryFilename": "solution.js",
                    "code": single_code,
                    "files": [],
                    "cliArgs": 'alpha "hello world" 42',
                },
            )
            assert r["result"]["passed"] and r["result"]["stdout"] == expected_line, r
            warm_single_ms.append(r["wallMs"])
            single_phases = (r.get("perf") or {}).get("phases") or {}
        results["challenge.warm_run_single"] = summarize(warm_single_ms, {"lastPhases": single_phases})
        print(f"  challenge.warm_run_single: p50={results['challenge.warm_run_single']['p50Ms']}ms p95={results['challenge.warm_run_single']['p95Ms']}ms", flush=True)

        # 3. Warm test suite (N=8)
        sol_test_code = """
import fs from "node:fs";
export function sumFile(path) {
  const arr = JSON.parse(fs.readFileSync(path, "utf8"));
  return arr.reduce((a, b) => a + b, 0);
}
export function double(n) { return n * 2; }
""".strip()
        test_code = """
import test, { describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { sumFile, double } from "./solution.js";

describe("bench suite", () => {
  let factor = 0;
  beforeEach(() => { factor = 1; });

  test("sums json fixture", () => {
    assert.equal(sumFile("./data.json") * factor, 15);
  });

  test("subtest checks", async (t) => {
    await t.test("double positive", () => {
      assert.equal(double(4), 8);
    });
    await t.test("double zero", () => {
      assert.equal(double(0), 0);
    });
  });

  test("double negative", () => {
    assert.equal(double(-3), -6);
  });
});
""".strip()
        test_ms: list[float] = []
        test_phases: dict[str, Any] = {}
        for _ in range(8):
            r = page.evaluate(
                "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                {
                    "mode": "sample-test",
                    "entryFilename": "solution.js",
                    "code": sol_test_code,
                    "testCode": test_code,
                    "files": [{"path": "data.json", "content": "[1,2,3,4,5]"}],
                },
            )
            assert r["result"]["passed"] and r["result"]["passedCount"] == 4 and r["result"]["failedCount"] == 0, r
            test_ms.append(r["wallMs"])
            test_phases = (r.get("perf") or {}).get("phases") or {}
        results["challenge.warm_test_suite"] = summarize(test_ms, {"lastPhases": test_phases})
        print(f"  challenge.warm_test_suite: p50={results['challenge.warm_test_suite']['p50Ms']}ms p95={results['challenge.warm_test_suite']['p95Ms']}ms", flush=True)

        # 4. Multifile 10 & 40 with fixture isolation check
        for count in (10, 40):
            mf_ms: list[float] = []
            mf_phases: dict[str, Any] = {}
            for seq in range(5):
                code, ffiles, exp = make_challenge_multifile(count, seq)
                r = page.evaluate(
                    "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                    {
                        "mode": "run",
                        "entryFilename": "solution.js",
                        "code": code,
                        "files": ffiles,
                    },
                )
                assert r["result"]["passed"] and r["result"]["stdout"] == exp, r
                mf_ms.append(r["wallMs"])
                mf_phases = (r.get("perf") or {}).get("phases") or {}
            results[f"challenge.multifile_{count}"] = summarize(mf_ms, {"lastPhases": mf_phases})
            print(f"  challenge.multifile_{count}: p50={results[f'challenge.multifile_{count}']['p50Ms']}ms", flush=True)

        # 5. Rapid edit loop (10x fresh ESM check)
        rapid_ms: list[float] = []
        for seq in range(1, 11):
            r = page.evaluate(
                "(arg) => window.__WC_BENCH__.runChallenge(arg)",
                {
                    "mode": "run",
                    "entryFilename": "solution.js",
                    "code": f"console.log('RUN_VAL_{seq}');\n",
                    "files": [],
                },
            )
            assert r["result"]["passed"] and r["result"]["stdout"] == f"RUN_VAL_{seq}", r
            rapid_ms.append(r["wallMs"])
        results["challenge.rapid_edit_loop"] = summarize(
            rapid_ms, {"totalMs": round(sum(rapid_ms), 2)}
        )
        print(f"  challenge.rapid_edit_loop: p50={results['challenge.rapid_edit_loop']['p50Ms']}ms total={results['challenge.rapid_edit_loop']['totalMs']}ms", flush=True)

        # 6. npm install cold & warm (unthrottled)
        npm_pkg = json.dumps(
            {
                "name": "bench-ms",
                "private": True,
                "type": "module",
                "dependencies": {"ms": "^2.1.3"},
            }
        )
        ch_code = "import ms from 'ms';\nconsole.log(ms('2 days'));\n"
        r_npm_cold = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": ch_code,
                "files": [{"path": "package.json", "content": npm_pkg}],
                "timeoutMs": 60000,
            },
        )
        assert r_npm_cold["result"]["passed"] and "172800000" in r_npm_cold["result"]["stdout"], r_npm_cold
        results["challenge.npm_install_cold"] = summarize(
            [r_npm_cold["wallMs"]], {"phases": (r_npm_cold.get("perf") or {}).get("phases")}
        )
        r_npm_warm = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": ch_code,
                "files": [{"path": "package.json", "content": npm_pkg}],
                "timeoutMs": 60000,
            },
        )
        assert r_npm_warm["result"]["passed"] and "172800000" in r_npm_warm["result"]["stdout"], r_npm_warm
        results["challenge.npm_install_warm"] = summarize(
            [r_npm_warm["wallMs"]], {"phases": (r_npm_warm.get("perf") or {}).get("phases")}
        )
        print(f"  challenge.npm_install_cold: {r_npm_cold['wallMs']}ms, warm: {r_npm_warm['wallMs']}ms", flush=True)

        # 7. Timeout recovery
        r_to = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": "while (true) {}\n",
                "files": [],
                "timeoutMs": 1200,
            },
        )
        assert r_to["result"]["timedOut"] is True, r_to
        r_rec = page.evaluate(
            "(arg) => window.__WC_BENCH__.runChallenge(arg)",
            {
                "mode": "run",
                "entryFilename": "solution.js",
                "code": "console.log('RECOVERED_OK');\n",
                "files": [],
            },
        )
        assert r_rec["result"]["passed"] and "RECOVERED_OK" in r_rec["result"]["stdout"], r_rec
        results["challenge.timeout_recovery"] = summarize(
            [r_rec["wallMs"]], {"timeoutWallMs": r_to["wallMs"], "phases": (r_rec.get("perf") or {}).get("phases")}
        )
        print(f"  challenge.timeout_recovery (healthy run after timeout): {r_rec['wallMs']}ms", flush=True)

        ctrl.stop()
        ctx.close()
    finally:
        b.close()


def run_suite_project(p: Any, results: dict[str, Any]) -> None:
    print("\n=== Suite C: Project & Code Folder Runner ===", flush=True)
    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        # 1. Mount & run 5, 40, 120 files (fresh pre-booted page for each) + rerun 1-edit for 40 & 120
        for count in (5, 40, 120):
            ctx, page, ctrl = open_bench_page(b)
            page.evaluate("() => window.__WC_BENCH__.bootOnly()")
            files, exp = make_project_files(count, edit_version=0)
            r_mount = page.evaluate(
                "([files, cmd]) => window.__WC_BENCH__.runProjectOneShot(files, cmd)",
                [files, "node index.js"],
            )
            assert r_mount["exitCode"] == 0 and exp in r_mount["output"], r_mount
            results[f"project.mount_and_run_{count}"] = summarize(
                [r_mount["durationMs"]], {"phases": (r_mount.get("perf") or {}).get("phases")}
            )
            print(f"  project.mount_and_run_{count}: {r_mount['durationMs']}ms", flush=True)

            if count in (40, 120):
                edit_ms: list[float] = []
                last_phases: dict[str, Any] = {}
                for v in range(1, 6):
                    efiles, eexp = make_project_files(count, edit_version=v)
                    r_edit = page.evaluate(
                        "([files, cmd]) => window.__WC_BENCH__.runProjectOneShot(files, cmd)",
                        [efiles, "node index.js"],
                    )
                    assert r_edit["exitCode"] == 0 and eexp in r_edit["output"], r_edit
                    edit_ms.append(r_edit["durationMs"])
                    last_phases = (r_edit.get("perf") or {}).get("phases") or {}
                results[f"project.rerun_1_edit_{count}"] = summarize(
                    edit_ms, {"lastPhases": last_phases}
                )
                print(f"  project.rerun_1_edit_{count}: p50={results[f'project.rerun_1_edit_{count}']['p50Ms']}ms", flush=True)

            if count == 40:
                cmd_ms: list[float] = []
                cmd_phases: dict[str, Any] = {}
                for _ in range(5):
                    rc = page.evaluate(
                        "([files, cmd]) => window.__WC_BENCH__.runCommand(files, cmd)",
                        [files, "node -e \"console.log('cmd-ok')\""],
                    )
                    assert rc["exitCode"] == 0 and "cmd-ok" in rc["output"], rc
                    cmd_ms.append(rc["durationMs"])
                    cmd_phases = (rc.get("perf") or {}).get("phases") or {}
                results["project.custom_cmd_40files"] = summarize(cmd_ms, {"lastPhases": cmd_phases})
                print(f"  project.custom_cmd_40files: p50={results['project.custom_cmd_40files']['p50Ms']}ms", flush=True)

                burst = page.evaluate(
                    "(files) => window.__WC_BENCH__.keystrokeSyncBurst(files, 'data/g_0/sub_0/item_0.txt', 50, 10)",
                    files,
                )
                assert burst["finalContent"] == "edit-49", burst
                results["project.keystroke_sync_burst"] = summarize(
                    [burst["settleMs"]],
                    {"dispatchLoopMs": burst["dispatchLoopMs"]},
                )
                print(
                    f"  project.keystroke_sync_burst: settle={burst['settleMs']}ms "
                    f"(dispatchLoop={burst['dispatchLoopMs']}ms)",
                    flush=True,
                )

            ctrl.stop()
            ctx.close()

        # 2. Static server-ready cold & warm
        ctx, page, ctrl = open_bench_page(b)
        page.evaluate("() => window.__WC_BENCH__.bootOnly()")
        sfiles_cold = make_static_files("cold")
        r_scold = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
            [sfiles_cold, "static"],
        )
        verify_static = page.evaluate(
            "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/' })",
            r_scold["port"],
        )
        assert verify_static["response"]["status"] == 200 and "Bench Static cold" in verify_static["response"]["body"], verify_static
        results["project.static_server_ready_cold"] = summarize(
            [r_scold["durationMs"]], {"phases": (r_scold.get("perf") or {}).get("phases")}
        )
        print(f"  project.static_server_ready_cold: {r_scold['durationMs']}ms", flush=True)

        swarm_ms: list[float] = []
        for idx in range(3):
            sfiles_warm = make_static_files(f"warm-{idx}")
            r_swarm = page.evaluate(
                "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
                [sfiles_warm, "static"],
            )
            verify_w = page.evaluate(
                "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/' })",
                r_swarm["port"],
            )
            assert verify_w["response"]["status"] == 200 and f"Bench Static warm-{idx}" in verify_w["response"]["body"], verify_w
            swarm_ms.append(r_swarm["durationMs"])
        results["project.static_server_ready_warm"] = summarize(swarm_ms)
        print(f"  project.static_server_ready_warm: p50={results['project.static_server_ready_warm']['p50Ms']}ms", flush=True)
        page.evaluate("() => window.__WC_BENCH__.stopProject()")
        ctrl.stop()
        ctx.close()

        # 3. Express install & start cold + warm rerun + switch project & return
        ctx, page, ctrl = open_bench_page(b)
        page.evaluate("() => window.__WC_BENCH__.bootOnly()")
        efiles1 = make_express_files(1)
        r_ex_cold = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
            [efiles1, "npm start"],
        )
        v1 = page.evaluate(
            "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
            r_ex_cold["port"],
        )
        assert v1["response"]["status"] == 200 and '"version":1' in v1["response"]["body"], v1
        results["project.express_install_and_start_cold"] = summarize(
            [r_ex_cold["durationMs"]], {"phases": (r_ex_cold.get("perf") or {}).get("phases")}
        )
        print(f"  project.express_install_and_start_cold: {r_ex_cold['durationMs']}ms", flush=True)

        ex_warm_ms: list[float] = []
        ex_warm_phases: dict[str, Any] = {}
        for ver in range(2, 5):
            efiles_v = make_express_files(ver)
            r_ex_w = page.evaluate(
                "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
                [efiles_v, "npm start"],
            )
            vv = page.evaluate(
                "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
                r_ex_w["port"],
            )
            assert vv["response"]["status"] == 200 and f'"version":{ver}' in vv["response"]["body"], vv
            ex_warm_ms.append(r_ex_w["durationMs"])
            ex_warm_phases = (r_ex_w.get("perf") or {}).get("phases") or {}
        results["project.express_rerun_warm"] = summarize(ex_warm_ms, {"lastPhases": ex_warm_phases})
        print(f"  project.express_rerun_warm: p50={results['project.express_rerun_warm']['p50Ms']}ms", flush=True)

        # Switch to plain Node Project B (no deps), then back to Express Project A
        plain_files, plain_exp = make_project_files(4, edit_version=0)
        r_plain = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectOneShot(files, cmd)",
            [plain_files, "node index.js"],
        )
        assert r_plain["exitCode"] == 0 and plain_exp in r_plain["output"], r_plain

        efiles_back = make_express_files(99)
        r_back = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
            [efiles_back, "npm start"],
        )
        vback = page.evaluate(
            "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
            r_back["port"],
        )
        assert vback["response"]["status"] == 200 and '"version":99' in vback["response"]["body"], vback
        results["project.switch_project_return"] = summarize(
            [r_back["durationMs"]], {"phases": (r_back.get("perf") or {}).get("phases")}
        )
        print(f"  project.switch_project_return: {r_back['durationMs']}ms", flush=True)

        page.evaluate("() => window.__WC_BENCH__.stopProject()")
        ctrl.stop()
        ctx.close()
    finally:
        b.close()


def run_suite_api(p: Any, results: dict[str, Any]) -> None:
    print("\n=== Suite D: API Explorer ===", flush=True)
    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        ctx, page, ctrl = open_bench_page(b)
        page.evaluate("() => window.__WC_BENCH__.bootOnly()")
        efiles = make_express_files(1)
        srv = page.evaluate(
            "([files, cmd]) => window.__WC_BENCH__.runProjectServer(files, cmd)",
            [efiles, "npm start"],
        )
        port = srv["port"]

        # 1. First request
        r1 = page.evaluate(
            "(port) => window.__WC_BENCH__.sendApiRequest({ port, method: 'GET', path: '/api/health' })",
            port,
        )
        assert r1["response"]["status"] == 200 and '"ok"' in r1["response"]["body"], r1
        results["api.first_request"] = summarize(
            [r1["durationMs"]], {"phases": (r1.get("perf") or {}).get("phases")}
        )
        print(f"  api.first_request: {r1['durationMs']}ms", flush=True)

        # 2. Warm sequential (N=10)
        seq_ms: list[float] = []
        for i in range(10):
            if i % 2 == 0:
                req = {"port": port, "method": "GET", "path": "/api/health"}
                res = page.evaluate("(req) => window.__WC_BENCH__.sendApiRequest(req)", req)
                assert res["response"]["status"] == 200 and '"ok"' in res["response"]["body"], res
            else:
                req = {
                    "port": port,
                    "method": "POST",
                    "path": "/api/echo",
                    "headers": {"Content-Type": "application/json"},
                    "body": json.dumps({"seq": i}),
                }
                res = page.evaluate("(req) => window.__WC_BENCH__.sendApiRequest(req)", req)
                parsed = json.loads(res["response"]["body"])
                assert res["response"]["status"] == 200 and parsed["echoed"]["seq"] == i, res
            seq_ms.append(res["durationMs"])
        results["api.warm_sequential"] = summarize(seq_ms)
        print(f"  api.warm_sequential: p50={results['api.warm_sequential']['p50Ms']}ms p95={results['api.warm_sequential']['p95Ms']}ms", flush=True)

        # 3. Burst 5 concurrent
        reqs = [
            {
                "port": port,
                "method": "POST",
                "path": "/api/echo",
                "headers": {"Content-Type": "application/json"},
                "body": json.dumps({"seq": idx}),
            }
            for idx in range(5)
        ]
        burst = page.evaluate("(reqs) => window.__WC_BENCH__.sendApiBurst(reqs)", reqs)
        for idx, resp in enumerate(burst["responses"]):
            parsed = json.loads(resp["body"])
            assert resp["status"] == 200 and parsed["echoed"]["seq"] == idx, resp
        results["api.burst_5"] = summarize([burst["durationMs"]])
        print(f"  api.burst_5: {burst['durationMs']}ms", flush=True)

        page.evaluate("() => window.__WC_BENCH__.stopProject()")
        ctrl.stop()
        ctx.close()
    finally:
        b.close()


def run_suite_ui(p: Any, results: dict[str, Any]) -> None:
    print("\n=== Suite E: Browser Main-Thread & Console Streaming ===", flush=True)
    b = p.chromium.launch(
        executable_path=CHROME_PATH,
        headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage"],
    )
    try:
        ctx, page, ctrl = open_bench_page(b)
        page.evaluate("() => window.__WC_BENCH__.bootOnly()")

        # 20-file project so CodeFolderWorkspace renders realistic tree + endpoint detection + CodeMirror
        files: list[dict[str, str]] = [
            {
                "path": "package.json",
                "content": json.dumps({"name": "ui-stream-bench", "type": "module"}),
            },
            {
                "path": "index.js",
                "content": """
let batch = 0;
function emit() {
  let out = "";
  for (let i = 0; i < 10; i++) {
    out += `[log ${batch * 10 + i}] processing simulated build output chunk payload\\n`;
  }
  process.stdout.write(out);
  batch += 1;
  if (batch < 100) {
    setTimeout(emit, 1);
  } else {
    console.log("STREAM_DONE_" + 1000);
  }
}
emit();
""".strip(),
            },
        ]
        for i in range(18):
            files.append(
                {
                    "path": f"src/routes/mod_{i}.js",
                    "content": f"export const mod{i} = {i};\n// router.get('/api/item{i}/:id', (req, res) => res.json({{ ok: true }}));\n",
                }
            )

        page.evaluate("(f) => window.__WC_BENCH__.mountCodeFolderWorkspace(f, 'node index.js')", files)
        page.wait_for_timeout(300)

        # Warm-run once so WebContainer project dir & node are already warmed up, then clear & measure run 2
        page.locator("button:has-text('Run in Browser')").click()
        page.wait_for_function("() => document.body.innerText.includes('STREAM_DONE_1000')", timeout=30000)
        page.wait_for_timeout(200)
        clear_btn = page.locator("button[title='Clear console']")
        if clear_btn.count() > 0:
            clear_btn.click()

        page.evaluate("() => window.__WC_BENCH__.startFrameAndLongTaskMonitor()")
        page.locator("button:has-text('Run in Browser')").click()
        page.wait_for_function("() => document.body.innerText.includes('STREAM_DONE_1000')", timeout=30000)
        rep = page.evaluate("() => window.__WC_BENCH__.stopFrameAndLongTaskMonitor()")
        results["ui.console_stream_1000_lines"] = summarize(
            [rep["durationMs"]],
            {
                "longTaskCount": rep["longTaskCount"],
                "totalBlockingTimeMs": rep["totalBlockingTimeMs"],
                "maxLongTaskMs": rep["maxLongTaskMs"],
                "maxFrameGapMs": rep["maxFrameGapMs"],
                "p95FrameGapMs": rep["p95FrameGapMs"],
                "frameCount": rep["frameCount"],
            },
        )
        print(
            f"  ui.console_stream_1000_lines: duration={rep['durationMs']}ms "
            f"TBT={rep['totalBlockingTimeMs']}ms longTasks={rep['longTaskCount']} "
            f"maxFrameGap={rep['maxFrameGapMs']}ms",
            flush=True,
        )

        ctrl.stop()
        ctx.close()
    finally:
        b.close()


def compare_reports(current: dict[str, Any], baseline: dict[str, Any]) -> bool:
    cur_metrics = current.get("metrics", {})
    base_metrics = baseline.get("metrics", {})
    print("\n## Benchmark Comparison vs Baseline\n")
    print("| Metric | Baseline p50 (ms) | Current p50 (ms) | Delta (%) | Status |")
    print("|---|---:|---:|---:|---|")
    has_regression = False
    for name in sorted(set(base_metrics.keys()) | set(cur_metrics.keys())):
        b_val = base_metrics.get(name, {}).get("p50Ms")
        c_val = cur_metrics.get(name, {}).get("p50Ms")
        if b_val is None or c_val is None:
            b_str = f"{b_val:.2f}" if isinstance(b_val, (int, float)) else "—"
            c_str = f"{c_val:.2f}" if isinstance(c_val, (int, float)) else "—"
            print(f"| `{name}` | {b_str} | {c_str} | — | skip |")
            continue
        pct = ((c_val - b_val) / b_val * 100.0) if b_val > 0 else 0.0
        # Consider >15% slowdown AND >15ms absolute slowdown as regression (avoids noise on tiny sub-20ms calls)
        is_reg = pct > 15.0 and (c_val - b_val) > 15.0
        if is_reg:
            has_regression = True
            status = "REGRESSION"
        elif pct <= -10.0:
            status = "FASTER"
        else:
            status = "OK"
        print(f"| `{name}` | {b_val:.2f} | {c_val:.2f} | {pct:+.1f}% | {status} |")
    return has_regression


def main() -> int:
    parser = argparse.ArgumentParser(description="Run real-browser WebContainer benchmarks.")
    parser.add_argument(
        "--suite",
        default="all",
        choices=["all", "fast", "boot", "throttled", "challenge", "project", "api", "ui"],
        help="Which benchmark suite to execute",
    )
    parser.add_argument("--output", type=str, default=None, help="Output JSON path")
    parser.add_argument("--compare", type=str, default=None, help="Baseline JSON to compare against")
    parser.add_argument("--no-build", action="store_true", help="Skip rebuilding dist-bench")
    args = parser.parse_args()

    out_path = Path(args.output) if args.output else REPO_ROOT / "benchmarks" / "results" / "latest.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)

    if not args.no_build or not DIST_BENCH_DIR.exists():
        build_bench_bundle()

    server = start_bench_server()
    results: dict[str, Any] = {}
    origins: set[str] = set()

    try:
        with sync_playwright() as p:
            if args.suite in ("all", "boot"):
                run_suite_boot(p, results, origins)
            if args.suite in ("all", "throttled"):
                run_suite_throttled(p, results)
            if args.suite in ("all", "challenge", "fast"):
                run_suite_challenge(p, results)
            if args.suite in ("all", "project", "fast"):
                run_suite_project(p, results)
            if args.suite in ("all", "api", "fast"):
                run_suite_api(p, results)
            if args.suite in ("all", "ui", "fast"):
                run_suite_ui(p, results)
    finally:
        stop_bench_server(server)

    report = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "suite": args.suite,
        "gitSha": subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=str(REPO_ROOT), text=True).strip(),
        "externalBootOrigins": sorted(origins),
        "metrics": results,
    }
    out_path.write_text(json.dumps(report, indent=2))
    print(f"\nSaved benchmark report to {out_path}", flush=True)
    if origins:
        print("Captured external boot origins:", sorted(origins), flush=True)

    if args.compare:
        baseline = json.loads(Path(args.compare).read_text())
        has_reg = compare_reports(report, baseline)
        if has_reg:
            print("\nWARNING: Regressions detected vs baseline!", file=sys.stderr)
            return 2

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
