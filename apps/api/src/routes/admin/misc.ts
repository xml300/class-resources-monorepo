import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { syncFromDrive } from "../../services/driveSync.js";

export const adminMiscRouter = Router();

const uploadsDir = path.resolve(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) =>
      cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_")}`),
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});

adminMiscRouter.post("/upload", upload.single("file"), (req, res) => {
  if (!req.file) return void res.status(400).json({ error: "No file uploaded" });
  res.status(201).json({
    url: `/uploads/${req.file.filename}`,
    filename: req.file.originalname,
    size: req.file.size,
  });
});

adminMiscRouter.post("/sync-materials", async (req, res, next) => {
  try {
    const force =
      req.query.force === "true" ||
      (typeof req.body === "object" &&
        req.body !== null &&
        (req.body as { force?: unknown }).force === true);
    res.json(await syncFromDrive({ force }));
  } catch (err) {
    if (err instanceof Error && err.message.includes("GOOGLE_DRIVE_API_KEY is not configured")) {
      return void res.status(503).json({ error: err.message });
    }
    next(err);
  }
});
