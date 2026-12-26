import { useState } from "react";
import type { BatchImportFailureItem } from "../../cards/cardBatchImport";
import type { FormattedCustomCardOutcome } from "../../cards/errors";
import { OriginalButton } from "../OriginalUi";
import { StandardModal } from "../StandardModal";
import "./cards.css";

export interface CardBatchImportResultModalProps {
  readonly open: boolean;
  readonly summary: FormattedCustomCardOutcome | null;
  readonly failures: readonly BatchImportFailureItem[];
  readonly onClose: () => void;
}

export function CardBatchImportResultModal({
  open,
  summary,
  failures,
  onClose,
}: CardBatchImportResultModalProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <StandardModal
      open={open && summary !== null}
      title={summary?.title ?? "提示"}
      onClose={() => { setExpanded(false); onClose(); }}
      closeLabel="确定"
    >
      <p className="card-inline-confirm-text">{summary?.message ?? ""}</p>
      {failures.length > 0 && (
        <div className="card-detail-section" style={{ marginBottom: 14 }}>
          <OriginalButton
            tone="gray"
            className="card-btn-compact"
            style={{ alignSelf: "flex-start" }}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "收起失败明细" : `展开失败明细（${failures.length}）`}
          </OriginalButton>
          {expanded && (
            <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12, color: "#7a3b50", maxHeight: 180, overflowY: "auto" }}>
              {failures.map((item, idx) => (
                <li key={idx} style={{ marginBottom: 4 }}>
                  <strong>{item.fileName}</strong>：{item.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </StandardModal>
  );
}
