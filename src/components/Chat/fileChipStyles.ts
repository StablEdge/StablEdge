import type { CSSProperties } from "react";
import { CHAT_FOLDER_CHIP_COLOR } from "./constants";
import { KIND_COLORS, resolveFileKind } from "./fileKindUtils";

export type ColoredFileChipStyle = Pick<CSSProperties, "backgroundColor" | "borderColor" | "color">;

/** 底色 / 描边的透明度：十六进制色拼后缀，主题变量（`var(...)`）走 color-mix，两种写法深浅一致。 */
const TINT_BG = { hex: "10", percent: 6 } as const;
const TINT_BORDER = { hex: "30", percent: 19 } as const;

function tint(color: string, { hex, percent }: { hex: string; percent: number }): string {
  return color.startsWith("var(")
    ? `color-mix(in srgb, ${color} ${percent}%, transparent)`
    : `${color}${hex}`;
}

/** chip 三件套颜色：同一主色派生淡底、淡描边和文字色。 */
export function chipTint(color: string): ColoredFileChipStyle {
  return { backgroundColor: tint(color, TINT_BG), borderColor: tint(color, TINT_BORDER), color };
}

/**
 * 文件、代码引用与 Office 引用 Chip 的唯一颜色入口。
 *
 * 返回标准 CSS 属性名，既可直接传给 React `style`，也可通过
 * `Object.assign(element.style, result)` 写入 contentEditable 的命令式 DOM。
 */
export function coloredFileChipStyle(
  fileName: string,
  { isDirectory = false }: { isDirectory?: boolean } = {},
): ColoredFileChipStyle {
  return chipTint(isDirectory ? CHAT_FOLDER_CHIP_COLOR : KIND_COLORS[resolveFileKind(fileName)]);
}
