import { useEffect, useState } from "react";
import { cardMediaArchivePath } from "../../cards/gccardArchive";
import { useApplicationResourceManager } from "../../resources/applicationResourceContext";
import type { ResourceConsumerLease } from "../../resources/contracts";
import { customCardResourceRef } from "../../resources/displayImage";

/**
 * Opens an object URL for a single media blob inside `user/cards/<cardId>`,
 * releasing the underlying snapshot lease on hash change or unmount.
 */
export function useCardMediaUrl(cardId: string | null, sha256: string | null | undefined): string | null {
  const manager = useApplicationResourceManager();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!cardId || !sha256) {
      setUrl(null);
      return;
    }
    let active = true;
    let lease: ResourceConsumerLease | null = null;
    void (async () => {
      const snapshot = await manager.createSnapshotFromRefs({ card: customCardResourceRef(cardId) });
      if (snapshot.status === "rejected" || !active) return;
      const acquired = await manager.acquireSnapshot(snapshot.value.snapshotId);
      if (acquired.status === "rejected") return;
      lease = acquired.value;
      if (!active) {
        await lease.release();
        lease = null;
        return;
      }
      const nextUrl = await lease.openObjectUrl("card", cardMediaArchivePath(sha256));
      if (active) setUrl(nextUrl);
      else {
        await lease.release();
        lease = null;
      }
    })().catch(() => {
      if (active) setUrl(null);
    });
    return () => {
      active = false;
      if (lease) {
        void lease.release();
        lease = null;
      }
    };
  }, [manager, cardId, sha256]);

  return url;
}
