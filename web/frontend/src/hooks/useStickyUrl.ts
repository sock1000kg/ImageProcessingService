import { useEffect, useState } from "react";

interface StickyUrlState {
  key: string;
  src: string | null;
  /** The player failed on `src` before a newer URL existed: take the next one as soon as it arrives. */
  waiting: boolean;
}

/**
 * Keeps the first non-null `url` for a `sourceKey` and ignores refreshed signatures of the same file. The caller
 * passes `url` only once it belongs to `sourceKey` (or null while it does not), so a new key takes `url` as it is.
 *
 * Why: a video keeps fetching byte ranges with the URL it started with; swapping `src` restarts playback at 0:00,
 * so the URL changes only when the old one actually failed (expired).
 */
export function useStickyUrl(url: string | null, sourceKey: string): { src: string | null; renew: () => boolean } {
  const [sticky, setSticky] = useState<StickyUrlState>({ key: sourceKey, src: url, waiting: false });

  useEffect(() => {
    setSticky((prev) => {
      if (prev.key !== sourceKey) {
        return { key: sourceKey, src: url, waiting: false };
      }
      if (prev.src === null && url !== null) {
        return { key: sourceKey, src: url, waiting: false };
      }
      if (prev.waiting && url !== null && url !== prev.src) {
        return { key: sourceKey, src: url, waiting: false };
      }
      return prev;
    });
  }, [url, sourceKey]);

  const src = sticky.key === sourceKey ? sticky.src : url;

  /**
   * Called when the player failed on `src`: switches to the latest URL if it is newer (returns true), otherwise takes
   * the next URL that arrives (returns false). Why wait: the failure can come before the hook has a fresh URL (the
   * URL hook fetches one after the same error), and the player would otherwise stay empty until a page reload.
   */
  const renew = (): boolean => {
    if (url === null || url === src) {
      setSticky((prev) => ({ ...prev, waiting: true }));
      return false;
    }
    setSticky({ key: sourceKey, src: url, waiting: false });
    return true;
  };

  return { src, renew };
}
