import { useState } from "react";
import { OriginalCheckBox } from "../OriginalCheckBox";
import { OriginalChoiceDialog } from "../OriginalChoiceDialog";
import "./cards.css";

export type CardConflictResolution = "cancel" | "skip" | "save_as_new" | "overwrite";

export interface CardConflictDialogProps {
  readonly open: boolean;
  readonly existingCardName: string;
  readonly batchMode?: boolean;
  readonly onResolve: (resolution: CardConflictResolution, applyToRemaining: boolean) => void;
}

/** Shared duplicate-card conflict dialog built with OriginalChoiceDialog. */
export function CardConflictDialog({
  open,
  existingCardName,
  batchMode = false,
  onResolve,
}: CardConflictDialogProps) {
  const [applyRemaining, setApplyRemaining] = useState(false);
  const name = existingCardName.trim();
  const message = name
    ? `卡牌库中已有「${name}」。\n覆盖更新会替换现有内容（包括已做的修改），或可另存为新卡。`
    : "卡牌库中已有同编号卡牌。\n覆盖更新会替换现有内容（包括已做的修改），或可另存为新卡。";

  const finish = (resolution: CardConflictResolution) => {
    const apply = applyRemaining;
    setApplyRemaining(false);
    onResolve(resolution, apply);
  };

  return (
    <OriginalChoiceDialog
      open={open}
      title="提示"
      message={batchMode ? undefined : message}
      onClose={() => finish(batchMode ? "skip" : "cancel")}
      choices={[
        { label: batchMode ? "跳过" : "取消", action: () => finish(batchMode ? "skip" : "cancel") },
        { label: "另存为新卡", action: () => finish("save_as_new") },
        { label: "覆盖更新", tone: "pink", action: () => finish("overwrite") },
      ]}
    >
      {batchMode ? (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
          <p className="card-inline-confirm-text" style={{ margin: 0, fontSize: 24, lineHeight: 1.4 }}>{message}</p>
          <OriginalCheckBox
            label="对其余重复卡牌执行相同操作"
            labelWidth={280}
            checked={applyRemaining}
            onChange={setApplyRemaining}
          />
        </div>
      ) : undefined}
    </OriginalChoiceDialog>
  );
}
