export type CustomCardErrorCode =
  | "unsupported_version"
  | "invalid_format"
  | "corrupt_data"
  | "zip_too_many_cards"
  | "zip_total_too_large"
  | "zip_empty"
  | "zip_corrupt"
  | "entry_oversize"
  | "save_failed"
  | "export_failed";

export class CustomCardError extends Error {
  readonly code: CustomCardErrorCode;
  readonly fileName?: string;
  readonly limitMb?: number;
  readonly cause?: unknown;

  constructor(
    code: CustomCardErrorCode,
    message: string,
    options: { readonly fileName?: string; readonly limitMb?: number; readonly cause?: unknown } = {},
  ) {
    super(message);
    this.name = "CustomCardError";
    this.code = code;
    this.fileName = options.fileName;
    this.limitMb = options.limitMb;
    this.cause = options.cause;
  }
}

export interface FormattedCustomCardOutcome {
  readonly tone: "info" | "error";
  readonly title: "提示" | "错误";
  readonly message: string;
}

/** Single shared user-facing message mapper for single files, ZIP entries, whole ZIPs, and save/export errors. */
export function formatCustomCardError(
  error: unknown,
  fallbackCode: CustomCardErrorCode = "corrupt_data",
): FormattedCustomCardOutcome {
  const code = error instanceof CustomCardError ? error.code : fallbackCode;
  const fileName = error instanceof CustomCardError ? error.fileName : undefined;
  const limitMb = error instanceof CustomCardError && error.limitMb !== undefined ? error.limitMb : 64;
  switch (code) {
    case "unsupported_version":
      return {
        tone: "error",
        title: "错误",
        message: "该卡牌文件版本高于当前 GarupaEditor 支持的版本，无法导入。\n请更新至最新版本后再试。",
      };
    case "invalid_format":
      return {
        tone: "error",
        title: "错误",
        message: "无法导入该文件，文件格式不受支持或不是有效的 .gccard 卡牌文件。\n请选择正确的卡牌文件后重试。",
      };
    case "zip_too_many_cards":
      return {
        tone: "error",
        title: "错误",
        message: "该 ZIP 压缩包内的卡牌超过 200 张上限，无法一次导入。\n请分批打包或直接多选 .gccard 文件导入。",
      };
    case "zip_total_too_large":
      return {
        tone: "error",
        title: "错误",
        message: "该 ZIP 压缩包解压后超过 512 MB 大小上限，无法导入。\n请拆分为多个较小的压缩包后重试。",
      };
    case "zip_empty":
      return {
        tone: "info",
        title: "提示",
        message: "该 ZIP 压缩包中未找到 .gccard 卡牌文件。\n请确认文件内容后重试。",
      };
    case "zip_corrupt":
      return {
        tone: "error",
        title: "错误",
        message: "无法读取该 ZIP 压缩包，文件可能已损坏或格式无效。\n请重新打包或获取文件后再试。",
      };
    case "entry_oversize":
      return {
        tone: "error",
        title: "错误",
        message: `「${fileName ?? "卡牌文件"}」超过 ${limitMb} MB，未能从压缩包导入，可解压后单独导入`,
      };
    case "save_failed":
      return {
        tone: "error",
        title: "错误",
        message: "保存卡牌失败，可能是磁盘空间不足或存储目录无法写入。\n请检查可用空间后重试。",
      };
    case "export_failed":
      return {
        tone: "error",
        title: "错误",
        message: "导出卡牌失败，可能是目标位置无法写入或磁盘空间不足。\n请检查保存路径与可用空间后重试。",
      };
    case "corrupt_data":
      return {
        tone: "error",
        title: "错误",
        message: "卡牌文件内容校验失败，文件可能已被修改或损坏。\n请重新获取该卡牌文件后再试。",
      };
  }
}
