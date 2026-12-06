import { Router } from "express";
import {
  buildGoogleSlidesEmbedUrl,
  buildGoogleSlidesViewUrl,
  extractGoogleSlidesId,
} from "@repo/shared";
import { env } from "../env.js";

export const slidesRouter = Router();

const PRESENTATION_ID_RE = /^[a-zA-Z0-9_-]{10,128}$/;
const PDF_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHED_DECKS = 12;
const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB
const FETCH_TIMEOUT_MS = 20_000;

interface CachedPdf {
  buffer: Buffer;
  fetchedAt: number;
}

const pdfCache = new Map<string, CachedPdf>();

function getCachedPdf(id: string): Buffer | null {
  const entry = pdfCache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > PDF_CACHE_TTL_MS) {
    pdfCache.delete(id);
    return null;
  }
  return entry.buffer;
}

function setCachedPdf(id: string, buffer: Buffer) {
  if (pdfCache.size >= MAX_CACHED_DECKS && !pdfCache.has(id)) {
    const oldestKey = pdfCache.keys().next().value;
    if (oldestKey) pdfCache.delete(oldestKey);
  }
  pdfCache.set(id, { buffer, fetchedAt: Date.now() });
}

async function fetchPdfFromUrl(url: string): Promise<Buffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        Accept: "application/pdf,*/*;q=0.8",
        "User-Agent": "ClassResourcesSlidesProxy/1.0",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const contentLength = Number(res.headers.get("content-length") || "0");
    if (contentLength > MAX_PDF_BYTES) {
      throw new Error("Presentation PDF exceeds maximum allowed size (25 MB)");
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > MAX_PDF_BYTES) {
      throw new Error("Presentation PDF exceeds maximum allowed size (25 MB)");
    }

    const buf = Buffer.from(arrayBuf);
    // Verify PDF magic header (%PDF-)
    if (buf.length < 5 || buf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return null;
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

slidesRouter.get("/resolve", (req, res) => {
  const rawUrl = typeof req.query.url === "string" ? req.query.url : "";
  const presentationId = extractGoogleSlidesId(rawUrl);
  if (!presentationId) {
    res.status(400).json({ error: "Invalid Google Slides URL or presentation ID" });
    return;
  }
  res.json({
    presentationId,
    pdfUrl: `/api/slides/${encodeURIComponent(presentationId)}/pdf`,
    embedUrl: buildGoogleSlidesEmbedUrl(presentationId),
    viewUrl: buildGoogleSlidesViewUrl(presentationId),
  });
});

slidesRouter.get("/:presentationId/pdf", async (req, res) => {
  const { presentationId } = req.params;
  if (!PRESENTATION_ID_RE.test(presentationId)) {
    res.status(400).json({ error: "Invalid presentation ID" });
    return;
  }

  const bypassCache = req.query.refresh === "1" || req.query.refresh === "true";
  if (!bypassCache) {
    const cached = getCachedPdf(presentationId);
    if (cached) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(cached);
      return;
    }
  }

  const candidateUrls: string[] = [
    `https://docs.google.com/presentation/d/${encodeURIComponent(
      presentationId
    )}/export/pdf`,
  ];

  if (env.GOOGLE_DRIVE_API_KEY) {
    candidateUrls.push(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        presentationId
      )}/export?mimeType=application/pdf&key=${encodeURIComponent(
        env.GOOGLE_DRIVE_API_KEY
      )}`
    );
  }

  try {
    let pdfBuffer: Buffer | null = null;
    for (const url of candidateUrls) {
      try {
        pdfBuffer = await fetchPdfFromUrl(url);
        if (pdfBuffer) break;
      } catch (err) {
        if (err instanceof Error && err.message.includes("exceeds maximum")) {
          res.status(413).json({ error: err.message });
          return;
        }
      }
    }

    if (!pdfBuffer) {
      res.status(502).json({
        error:
          "Unable to export this Google Slides presentation as PDF. Ensure the deck is shared as 'Anyone with the link can view'.",
      });
      return;
    }

    setCachedPdf(presentationId, pdfBuffer);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("Failed to proxy Google Slides PDF:", err);
    res.status(502).json({
      error: "Failed to fetch Google Slides presentation",
    });
  }
});
