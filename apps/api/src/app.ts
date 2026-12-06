import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./env.js";
import { authRouter } from "./routes/auth.js";
import { daysRouter } from "./routes/days.js";
import { exercisesRouter } from "./routes/exercises.js";
import { codeRouter } from "./routes/code.js";
import { miniProjectsRouter } from "./routes/miniProjects.js";
import { resourcesRouter } from "./routes/resources.js";
import { adminRouter } from "./routes/admin.js";
import { webrtcRouter } from "./routes/webrtc.js";
import { slidesRouter } from "./routes/slides.js";
import { aiRouter } from "./routes/ai.js";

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
    app.use(
      express.static(webDistDir, {
        setHeaders(res, filePath) {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else if (path.basename(filePath) === "index.html") {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/uploads")) {
        return next();
      }
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtmlPath);
    });
  }

  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}
