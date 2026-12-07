import { Router, type Response } from "express";
import {
  buildGoogleSlidesEmbedUrl,
  buildGoogleSlidesViewUrl,
  extractGoogleSlidesId,
} from "@repo/shared";
import { env } from "../env.js";

export const slidesRouter = Router();

const PRESENTATION_ID_RE = /^[a-zA-Z0-9_-]{10,128}$/;
const PDF_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHED_DECKS = 8;
const MAX_CACHE_TOTAL_BYTES = 80 * 1024 * 1024; // 80 MB total heap cap
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

interface CachedPdf {
  buffer: Buffer;
  fetchedAt: number;
}

const pdfCache = new Map<string, CachedPdf>();
let pdfCacheBytes = 0;

function evictEntry(id: string) {
  const entry = pdfCache.get(id);
  if (!entry) return;
  pdfCache.delete(id);
  pdfCacheBytes -= entry.buffer.byteLength;
}

function getCachedPdf(id: string): Buffer | null {
  const entry = pdfCache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > PDF_CACHE_TTL_MS) {
    evictEntry(id);
    return null;
  }
  // LRU touch
  pdfCache.delete(id);
  pdfCache.set(id, entry);
  return entry.buffer;
}

function setCachedPdf(id: string, buffer: Buffer) {
  evictEntry(id);
  if (buffer.byteLength > MAX_CACHE_TOTAL_BYTES) return;
  while (
    pdfCache.size >= MAX_CACHED_DECKS ||
    pdfCacheBytes + buffer.byteLength > MAX_CACHE_TOTAL_BYTES
  ) {
    const oldest = pdfCache.keys().next().value;
    if (!oldest) break;
    evictEntry(oldest);
  }
  pdfCache.set(id, { buffer, fetchedAt: Date.now() });
  pdfCacheBytes += buffer.byteLength;
}

// Periodic TTL sweep so expired PDFs don't sit in heap indefinitely
setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of pdfCache) {
    if (now - entry.fetchedAt > PDF_CACHE_TTL_MS) evictEntry(id);
  }
}, 60_000).unref();

function sendPdf(res: Response, buffer: Buffer) {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(buffer);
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

    if (Number(res.headers.get("content-length") || "0") > MAX_PDF_BYTES) {
      throw new Error("Presentation PDF exceeds maximum allowed size (25 MB)");
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > MAX_PDF_BYTES) {
      throw new Error("Presentation PDF exceeds maximum allowed size (25 MB)");
    }
    const buf = Buffer.from(arrayBuf);
    return buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-" ? buf : null;
  } finally {
    clearTimeout(timer);
  }
}

slidesRouter.get("/resolve", (req, res) => {
  const presentationId = extractGoogleSlidesId(typeof req.query.url === "string" ? req.query.url : "");
  if (!presentationId) {
    return void res.status(400).json({ error: "Invalid Google Slides URL or presentation ID" });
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
    return void res.status(400).json({ error: "Invalid presentation ID" });
  }

  const bypassCache = req.query.refresh === "1" || req.query.refresh === "true";
  if (!bypassCache) {
    const cached = getCachedPdf(presentationId);
    if (cached) return void sendPdf(res, cached);
  }

  const encodedId = encodeURIComponent(presentationId);
  const candidateUrls = [`https://docs.google.com/presentation/d/${encodedId}/export/pdf`];
  if (env.GOOGLE_DRIVE_API_KEY) {
    candidateUrls.push(
      `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=application/pdf&key=${encodeURIComponent(env.GOOGLE_DRIVE_API_KEY)}`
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
          return void res.status(413).json({ error: err.message });
        }
      }
    }

    if (!pdfBuffer) {
      return void res.status(502).json({
        error: "Unable to export this Google Slides presentation as PDF. Ensure the deck is shared as 'Anyone with the link can view'.",
      });
    }

    setCachedPdf(presentationId, pdfBuffer);
    sendPdf(res, pdfBuffer);
  } catch (err) {
    console.error("Failed to proxy Google Slides PDF:", err);
    res.status(502).json({ error: "Failed to fetch Google Slides presentation" });
  }
});
