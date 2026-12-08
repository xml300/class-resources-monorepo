import { useCallback, useState } from "react";
import { PUBLISH_NOW, getPublishStatus } from "@repo/shared";

/** Shared publish/unpublish toggle state for admin list pages. */
export function usePublishToggle<T extends { id: string; publishedAt: string | null }>(
  updateFn: (id: string, publishedAt: string | null) => Promise<unknown>,
  onSuccess: () => Promise<void> | void,
  onError: (message: string) => void
) {
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const togglePublish = useCallback(
    async (item: T) => {
      setTogglingId(item.id);
      try {
        const isLive = getPublishStatus(item.publishedAt) === "published";
        await updateFn(item.id, isLive ? null : PUBLISH_NOW);
        await onSuccess();
      } catch (err) {
        onError(err instanceof Error ? err.message : "Failed to update status");
      } finally {
        setTogglingId(null);
      }
    },
    [updateFn, onSuccess, onError]
  );

  return { togglingId, togglePublish };
}

/** Shared delete-confirmation modal state for admin list pages. */
export function useDeleteConfirm<T extends { id: string }>(
  deleteFn: (id: string) => Promise<unknown>,
  onSuccess: () => Promise<void> | void,
  onError: (message: string) => void,
  fallbackError = "Failed to delete item"
) {
  const [deletingItem, setDeletingItem] = useState<T | null>(null);
  const [deleting, setDeleting] = useState(false);

  const confirmDelete = useCallback(async () => {
    if (!deletingItem) return;
    setDeleting(true);
    try {
      await deleteFn(deletingItem.id);
      setDeletingItem(null);
      await onSuccess();
    } catch (err) {
      onError(err instanceof Error ? err.message : fallbackError);
    } finally {
      setDeleting(false);
    }
  }, [deletingItem, deleteFn, onSuccess, onError, fallbackError]);

  return {
    deletingItem,
    deleting,
    requestDelete: setDeletingItem,
    cancelDelete: () => setDeletingItem(null),
    confirmDelete,
  };
}
