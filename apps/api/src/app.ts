import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./env.js";
import { authRouter } from "./routes/auth.js";
import { daysRouter } from "./routes/days.js";
import { codeRouter, exercisesRouter, resourcesRouter } from "./routes/resources.js";
import { miniProjectsRouter } from "./routes/miniProjects.js";
import { adminRouter } from "./routes/admin.js";
import { webrtcRouter } from "./routes/webrtc.js";
import { slidesRouter } from "./routes/slides.js";
import { aiRouter } from "./routes/ai.js";
import { GithubApiError } from "./services/githubClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, "../../web/dist");

export function createApp() {
  const app = express();

  app.use((_req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    next();
  });

  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "15mb" }));
  app.use(cookieParser());

  app.use("/uploads", express.static(path.resolve(process.cwd(), "uploads")));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/days", daysRouter);
  app.use("/api/exercises", exercisesRouter);
  app.use("/api/code", codeRouter);
  app.use("/api/mini-projects", miniProjectsRouter);
  app.use("/api/resources", resourcesRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/webrtc", webrtcRouter);
  app.use("/api/slides", slidesRouter);
  app.use("/api/ai", aiRouter);

  // Serve built Vite frontend from backend when available
  const indexHtmlPath = path.join(webDistDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    const setNoStoreHeaders = (res: express.Response) => {
      res.setHeader(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, proxy-revalidate"
      );
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.setHeader("Surrogate-Control", "no-store");
    };

    // Hashed Vite assets under /assets/* are immutable; missing old chunks return 404 (never index.html)
    app.use(
      "/assets",
      express.static(path.join(webDistDir, "assets"), {
        maxAge: "1y",
        immutable: true,
      })
    );
    app.use("/assets", (_req, res) => {
      setNoStoreHeaders(res);
      res.status(404).end();
    });

    // Non-hashed root files (e.g. version.json, favicons) must never be cached stale
    app.use(
      express.static(webDistDir, {
        index: false,
        etag: false,
        lastModified: false,
        setHeaders(res) {
          setNoStoreHeaders(res);
        },
      })
    );

    app.get("*", (req, res, next) => {
      if (
        req.path.startsWith("/api") ||
        req.path.startsWith("/uploads") ||
        req.path.startsWith("/assets")
      ) {
        return next();
      }
      setNoStoreHeaders(res);
      res.sendFile(indexHtmlPath, { etag: false, lastModified: false });
    });
  }

  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof GithubApiError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}
