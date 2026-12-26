import { formatCustomCardError, type FormattedCustomCardOutcome } from "./errors";

export interface BatchImportFailureItem {
  readonly fileName: string;
  readonly message: string;
}

export interface BatchImportSummaryInput {
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
  readonly singleCardName?: string;
}

/** Formats batch card import outcome messages. */
export function formatBatchImportSummary(input: BatchImportSummaryInput): FormattedCustomCardOutcome {
  const { imported, skipped, failed, singleCardName } = input;
  const total = imported + skipped + failed;

  if (imported === 0 && skipped === 0 && failed > 0) {
    return {
      tone: "error",
      title: "错误",
      message: `批量导入失败，${failed} 张卡牌均未能导入。\n请展开查看失败原因后重试。`,
    };
  }
  if (imported === 0 && failed === 0 && skipped > 0) {
    return {
      tone: "info",
      title: "提示",
      message: `已跳过全部 ${skipped} 张重复卡牌，未导入新卡牌。`,
    };
  }
  if (total === 1 && imported === 1 && singleCardName !== undefined) {
    return {
      tone: "info",
      title: "提示",
      message: `已导入卡牌「${singleCardName}」`,
    };
  }
  if (failed === 0 && skipped === 0 && imported > 0) {
    return {
      tone: "info",
      title: "提示",
      message: `已成功导入 ${imported} 张卡牌`,
    };
  }
  const parts: string[] = [];
  if (imported > 0) parts.push(`成功 ${imported} 张`);
  if (skipped > 0) parts.push(`跳过 ${skipped} 张`);
  if (failed > 0) parts.push(`失败 ${failed} 张`);
  return {
    tone: "info",
    title: "提示",
    message: `批量导入完成：${parts.join("，")}。`,
  };
}

export function formatSingleCardImportError(error: unknown): FormattedCustomCardOutcome {
  return formatCustomCardError(error, "corrupt_data");
}

export function formatWholeZipOutcome(error: unknown): FormattedCustomCardOutcome {
  return formatCustomCardError(error, "zip_corrupt");
}

export function sanitizeCardExportFileName(displayName: string): string {
  const cleaned = displayName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
  return `${cleaned || "custom-card"}.gccard`;
}
