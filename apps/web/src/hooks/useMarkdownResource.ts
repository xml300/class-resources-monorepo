import { useCallback, useEffect, useState } from "react";
import type { ResourceWithDayDTO } from "@repo/shared";
import { api } from "../lib/api";
import { isMarkdownUrl } from "../lib/resourceUtils";

/** Loads markdown content from a resource (inline or remote `.md` URL) with manual refresh support. */
export function useMarkdownResource(
  resource: ResourceWithDayDTO | null,
  onUpdated?: (updated: ResourceWithDayDTO) => void
) {
  const [fetchedMarkdown, setFetchedMarkdown] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const hasRemoteMarkdown = Boolean(resource?.url && isMarkdownUrl(resource.url));

  useEffect(() => {
    if (!resource || resource.content || !hasRemoteMarkdown || !resource.url) {
      setFetchedMarkdown(null);
      return;
    }
    let cancelled = false;
    fetch(resource.url)
      .then((res) => (res.ok ? res.text() : Promise.reject()))
      .then((text) => {
        if (!cancelled) setFetchedMarkdown(text);
      })
      .catch(() => {
        if (!cancelled) setFetchedMarkdown(null);
      });
    return () => {
      cancelled = true;
    };
  }, [resource, hasRemoteMarkdown]);

  const handleRefresh = useCallback(async () => {
    if (!resource || refreshing) return;
    setRefreshing(true);
    try {
      const { resource: updated } = await api.refreshResourceMarkdown(resource.dayId, resource.id);
      onUpdated?.({ ...resource, ...updated });
    } catch {
      // ignore refresh failures
    } finally {
      setRefreshing(false);
    }
  }, [resource, refreshing, onUpdated]);

  const markdownContent = resource?.content || fetchedMarkdown || null;
  const canRefresh = Boolean(resource?.url && (resource.content || hasRemoteMarkdown));

  return { markdownContent, refreshing, canRefresh, handleRefresh };
}
