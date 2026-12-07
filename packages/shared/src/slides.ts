const SLIDES_HOSTS = ["docs.google.com", "slides.google.com", "drive.google.com"];

export function extractGoogleSlidesId(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (/^[a-zA-Z0-9_-]{16,128}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (!SLIDES_HOSTS.some((h) => parsed.hostname.endsWith(h))) return null;
    return /\/presentation\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/.exec(parsed.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function isGoogleSlidesUrl(rawUrl: string | null | undefined): boolean {
  return extractGoogleSlidesId(rawUrl) !== null;
}

export function buildGoogleSlidesEmbedUrl(presentationId: string): string {
  return `https://docs.google.com/presentation/d/${encodeURIComponent(presentationId)}/embed?start=false&loop=false&delayms=60000`;
}

export function buildGoogleSlidesViewUrl(presentationId: string): string {
  return `https://docs.google.com/presentation/d/${encodeURIComponent(presentationId)}/present`;
}
