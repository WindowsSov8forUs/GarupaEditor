import { useEffect } from "react";
import { originalLoading } from "./originalLoadingState";
type DownloadProgressModalProps = { visible: boolean; blocking: boolean };
/** The NetworkIndicator for an operation in progress; only transport displays byte progress. */
export function DownloadProgressModal({ visible, blocking }: DownloadProgressModalProps) {
  // The NetworkIndicator, with a transfer's progress while one runs.
  useEffect(() => { if (visible) return originalLoading.hold("network", {}, { downloadProgress: true }).release; }, [visible]);
  return visible && blocking ? <div className="download-progress-lock-mask" aria-hidden="true" /> : null;
}
