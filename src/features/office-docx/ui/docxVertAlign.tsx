import type { CSSProperties, ReactNode } from "react";

import type { DocxRunStyle } from "../../../generated/commands";

/**
 * 上标 / 下标（w:vertAlign）。WPS 实测（d1_sizes_in_line、y26、p1_rpr、t_floattable_del_empty）：
 * - 字号是原字号的 0.65（10.5pt → 6.85、12pt → 7.8）；断行量宽按缩小后的字号（linebreak/paragraphChars.ts）；
 * - 上标基线抬高原字号的 1/3（12pt 抬 4.0、10.5pt 抬 3.4），下标降低原字号的 0.08（约 0.84pt）；
 * - 行高仍按原字号算：外层 run 的 span 保持原字号，缩小与位移只做在内层，内层行高为 0、位移用相对定位，
 *   不撑高行盒。
 */
export const DOCX_VERT_ALIGN_SCALE = 0.65;
const SUPERSCRIPT_RISE = 1 / 3;
const SUBSCRIPT_DROP = 0.08;

type VertAlignStyle = Pick<DocxRunStyle, "vertAlign">;

/** 量宽用的字号倍数：上标 / 下标 0.65，其余 1。 */
export function vertAlignScale(style: VertAlignStyle): number {
  return style.vertAlign === "superscript" || style.vertAlign === "subscript"
    ? DOCX_VERT_ALIGN_SCALE
    : 1;
}

function shiftEm(style: VertAlignStyle): number {
  const offset = style.vertAlign === "superscript" ? -SUPERSCRIPT_RISE : SUBSCRIPT_DROP;
  // 内层 em 已是缩小后的字号：按原字号的比例换算。
  return offset / DOCX_VERT_ALIGN_SCALE;
}

/** 上标 / 下标的 run 内容包一层缩小、位移的 span；普通 run 原样返回。 */
export function withVertAlign(style: VertAlignStyle, content: ReactNode): ReactNode {
  if (vertAlignScale(style) === 1 || content === null) return content;
  const css: CSSProperties = {
    fontSize: `${DOCX_VERT_ALIGN_SCALE}em`,
    lineHeight: 0,
    position: "relative",
    top: `${shiftEm(style)}em`,
  };
  return (
    <span data-docx-vert-align={style.vertAlign ?? undefined} style={css}>
      {content}
    </span>
  );
}
