/**
 * 文本框计数口径：字数按 Unicode 码点（与 Rust `chars().count()` 一致），字节按 UTF-8。
 * 「展开编辑」弹窗和多行框下方的计数都从这里取，不各自实现。
 */
export type TextLimitUnit = "chars" | "bytes";

export interface TextLimit {
  max: number;
  unit: TextLimitUnit;
}

const ENCODER = new TextEncoder();

export function measureText(text: string, unit: TextLimitUnit): number {
  return unit === "bytes" ? ENCODER.encode(text).length : [...text].length;
}

/** 计数文案的 i18n 键（common 命名空间），参数 `{ used, max }`。 */
export function limitCountKey(unit: TextLimitUnit): string {
  return unit === "bytes" ? "textInput.countBytes" : "textInput.countChars";
}

/**
 * 多行框的「主操作」快捷键：Ctrl+Enter（Mac 上 Cmd+Enter）。输入法组字时的回车不算。
 * 单行框（`singleLine`）里光按 Enter 就算。
 */
export function isSubmitKey(
  event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    nativeEvent: { isComposing?: boolean };
  },
  singleLine = false,
): boolean {
  if (event.key !== "Enter" || event.nativeEvent.isComposing === true) return false;
  return singleLine || event.ctrlKey || event.metaKey;
}
