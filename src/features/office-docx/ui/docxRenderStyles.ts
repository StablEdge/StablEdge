import type { CSSProperties } from "react";

import type { DocxBlock, DocxCellBorder } from "../../../generated/commands";
import { CSS_PX_PER_INCH } from "../constants";
import { twipsToPx } from "./docxLayout";

type PrimaryRunStyleSource = {
  fontFamily?: string | null;
  latinFontFamily?: string | null;
  sizeHalfPt: number | null;
};

/** 段落主 run（字号最大者）的字体与字号；latinFontFamily 供西文行选行高度量。 */
export function primaryRunStyleOf(
  runs: { style: PrimaryRunStyleSource }[],
  fallback: string | null | undefined,
): {
  fontFamily: string | null | undefined;
  latinFontFamily: string | null | undefined;
  sizeHalfPt: number | null | undefined;
} {
  let best: PrimaryRunStyleSource | null = null;
  for (const run of runs) {
    const size = run.style.sizeHalfPt ?? 0;
    if (!best || size > (best.sizeHalfPt ?? 0)) best = run.style;
  }
  return {
    fontFamily: best?.fontFamily ?? fallback,
    latinFontFamily: best ? (best.latinFontFamily ?? best.fontFamily ?? fallback) : fallback,
    sizeHalfPt: best?.sizeHalfPt,
  };
}

export function fontSizeValue(sizeHalfPt: number | null | undefined): string | undefined {
  return sizeHalfPt ? `${sizeHalfPt / 2}pt` : undefined;
}

export function numberingTextOf(block: Extract<DocxBlock, { kind: "paragraph" }>): string | null {
  return (
    block.numberingText ??
    (block as unknown as { numbering_text?: string | null }).numbering_text ??
    null
  );
}

export function colorValue(hex: string | null | undefined): string | undefined {
  return hex ? `#${hex}` : undefined;
}

/**
 * OOXML 下划线类型（ST_Underline）→ CSS text-decoration-style。CSS 只有五种线型：
 * 点划组合（dotDash / dotDotDash …）归入 dashed，加粗变体（*Heavy / thick）只保留线型；
 * words（只划字不划空格）CSS 无对应，按实线画。
 */
export function underlineDecorationStyle(
  kind: string | null | undefined,
): CSSProperties["textDecorationStyle"] {
  if (!kind) return "solid";
  if (kind.startsWith("wavyDouble") || kind === "double") return "double";
  if (kind.startsWith("wav")) return "wavy";
  if (kind.startsWith("dotted")) return "dotted";
  if (kind.startsWith("dash") || kind.startsWith("dot")) return "dashed";
  return "solid";
}

export function textAlignValue(align: string): CSSProperties["textAlign"] {
  if (align === "center") return "center";
  if (align === "right") return "right";
  if (align === "both" || align === "distribute") return "justify";
  return "left";
}

export function twipsStyle(twips: number | null | undefined): string | undefined {
  return typeof twips === "number" ? `${twipsToPx(twips)}px` : undefined;
}

/** 取单元格四边中任意一条已解析出的边框颜色，作为缺色边框的回退（用文档自身色，不硬编码）。 */
export function cellBorderColorOf(style: {
  borderTop?: DocxCellBorder | null;
  borderRight?: DocxCellBorder | null;
  borderBottom?: DocxCellBorder | null;
  borderLeft?: DocxCellBorder | null;
}): string | null {
  for (const edge of [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft]) {
    if (edge?.color) return edge.color;
  }
  return null;
}

export function cellBorderStyle(
  border: DocxCellBorder | null | undefined,
  fallbackColor: string | null,
): string | undefined {
  // 只要边框存在（有线宽且非 nil/none）就绘制。颜色优先级：本边色（解析阶段已把 auto
  // 解析为主题 dk1）→ 同格其它边的颜色回退；都缺失才不画，避免硬编码绝对色值。
  if (!border?.sizeEighthPt) return undefined;
  if (border.style === "nil" || border.style === "none") return undefined;
  const color = border.color ?? fallbackColor;
  if (!color) return undefined;
  // sizeEighthPt 是八分之一磅；至少 0.75pt 以保证在缩放下仍可见。
  const widthPt = Math.max(0.75, border.sizeEighthPt / 8);
  return `${widthPt}pt solid #${color}`;
}

/** 对角线边框（斜线表头）的描边参数；颜色规则与 cellBorderStyle 一致（已参数化、无硬编码）。 */
export function diagonalStroke(
  border: DocxCellBorder | null | undefined,
  fallbackColor: string | null,
): { color: string; widthPx: number } | null {
  if (!border?.sizeEighthPt) return null;
  if (border.style === "nil" || border.style === "none") return null;
  const color = border.color ?? fallbackColor;
  if (!color) return null;
  const widthPt = Math.max(0.75, border.sizeEighthPt / 8);
  return { color: `#${color}`, widthPx: (widthPt * CSS_PX_PER_INCH) / 72 };
}
