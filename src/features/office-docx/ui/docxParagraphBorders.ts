import type { CSSProperties } from "react";

import type { DocxParagraphBorderEdge, DocxParagraphBorders } from "../../../generated/commands";
import { CSS_PX_PER_INCH } from "../constants";

/**
 * 段落边框（w:pBdr）的画法。哪一段画哪几条线由 worker 结算好（docx-paragraph-borders.mjs），这里只管：
 * - 高度：上 / 下边框各占「space + 线高」，用内边距留出来（不用 CSS border：浏览器会把边框宽度取整到设备像素，
 *   0.5 磅的线会多占三分之一像素，逐段累加后分页就偏了）；
 * - 左右：线画在文字区外面，文字位置和行宽不变（外边距向外让出「space + 线宽」，再用内边距补回来）；
 * - 线：用背景渐变画在内边距盒的边上，粗细取整到至少 1px；双线类画两条，虚线 / 点线用重复渐变，
 *   波浪线、立体线按单线画（线高照 WPS 留够）。
 * - nil / none 的边（worker 只在它占高度时下发，见 docx-paragraph-borders.mjs）：只留高度，不画线。
 * 没做：一组带左右边框的段落之间有段距时，竖线在段距处是断开的。
 */
const PX_PER_PT = CSS_PX_PER_INCH / 72;

const DOUBLE_LINES: ReadonlySet<string> = new Set([
  "double",
  "triple",
  "doubleWave",
  "thinThickSmallGap",
  "thickThinSmallGap",
  "thinThickThinSmallGap",
  "thinThickMediumGap",
  "thickThinMediumGap",
  "thinThickThinMediumGap",
  "thinThickLargeGap",
  "thickThinLargeGap",
  "thinThickThinLargeGap",
]);
const DASHED_LINES: ReadonlySet<string> = new Set([
  "dashed",
  "dashSmallGap",
  "dotDash",
  "dotDotDash",
  "dashDotStroked",
]);
const VOID_LINES: ReadonlySet<string> = new Set(["nil", "none"]);

type Side = "top" | "bottom" | "left" | "right";

interface Layer {
  image: string;
  size: string;
  position: string;
}

const bandPx = (edge: DocxParagraphBorderEdge): number => (edge.spacePt + edge.widthPt) * PX_PER_PT;

/** 线的背景图：实线是纯色；点线 / 虚线沿线的方向「画 on、空 off」重复（都是线粗 t 的倍数）。 */
function strokeImage(style: string, color: string, t: number, horizontal: boolean): string {
  const dotted = style === "dotted";
  if (!dotted && !DASHED_LINES.has(style)) return `linear-gradient(${color}, ${color})`;
  const on = (dotted ? 1 : 3) * t;
  const period = on + (dotted ? 1 : 2) * t;
  const stops = `${color} 0 ${on}px, transparent ${on}px ${period}px`;
  return `repeating-linear-gradient(${horizontal ? "90deg" : "180deg"}, ${stops})`;
}

/** 一条边的背景层：线贴着内边距盒的外缘；双线类在线高范围的内外两侧各画一条。 */
function edgeLayers(edge: DocxParagraphBorderEdge, side: Side): Layer[] {
  if (VOID_LINES.has(edge.style)) return [];
  const color = edge.color ? `#${edge.color}` : "currentColor";
  const horizontal = side === "top" || side === "bottom";
  const band = edge.widthPt * PX_PER_PT;
  const twoLines = DOUBLE_LINES.has(edge.style) && band >= 3;
  const stroke = twoLines ? band / 3 : (edge.sizeEighthPt / 8) * PX_PER_PT;
  const t = Math.max(1, Math.round(Math.min(stroke, band)));
  const offsets = twoLines ? [0, Math.max(t + 1, Math.round(band) - t)] : [0];
  const far = side === "bottom" || side === "right";
  return offsets.map((offset) => {
    const at = far ? `calc(100% - ${offset}px)` : `${offset}px`;
    return {
      image: strokeImage(edge.style, color, t, horizontal),
      size: horizontal ? `100% ${t}px` : `${t}px 100%`,
      position: horizontal ? `0 ${at}` : `${at} 0`,
    };
  });
}

export interface DocxParagraphBorderCss {
  /** 内边距与背景层，直接并进段落 style。 */
  style: CSSProperties;
  /** 有左 / 右边框时替换缩进的外边距。 */
  marginLeft?: string;
  marginRight?: string;
  /** 分页用（px）：排到页首时比测量流多出的高度、段末边框占的高度。 */
  growPx: number;
  bottomPx: number;
}

interface IndentCss {
  marginLeft?: string;
  marginRight?: string;
  /** 悬挂缩进量（正的 CSS 长度）：首行向左伸出文字区，边框盒的左缘要让到它外面。 */
  hanging?: string;
}

/** pageTop：这一段排在页首（页面流里的第一块，且不是跨页段落的续片）。 */
export function paragraphBorderCss(
  borders: DocxParagraphBorders | null | undefined,
  indent: IndentCss,
  pageTop: boolean,
): DocxParagraphBorderCss | null {
  if (!borders) return null;
  const top = borders.top ?? (pageTop ? borders.pageTop : null) ?? null;
  const padTop = top ? bandPx(top) : (borders.padTopPt ?? 0) * PX_PER_PT;
  const regrow = !borders.top && borders.pageTop ? bandPx(borders.pageTop) : 0;
  const bottomPx = borders.bottom ? bandPx(borders.bottom) : 0;
  const layers: Layer[] = [];
  const style: CSSProperties = {};
  if (top) layers.push(...edgeLayers(top, "top"));
  if (padTop > 0) style.paddingTop = padTop;
  if (borders.bottom) {
    layers.push(...edgeLayers(borders.bottom, "bottom"));
    style.paddingBottom = bottomPx;
  }
  const out: DocxParagraphBorderCss = {
    style,
    growPx: Math.max(0, regrow - (borders.padTopPt ?? 0) * PX_PER_PT),
    bottomPx,
  };
  if (borders.left) {
    const pad = bandPx(borders.left);
    layers.push(...edgeLayers(borders.left, "left"));
    const hang = indent.hanging;
    style.paddingLeft = hang ? `calc(${hang} + ${pad}px)` : pad;
    out.marginLeft = `calc(${indent.marginLeft ?? "0px"} - ${hang ?? "0px"} - ${pad}px)`;
  }
  if (borders.right) {
    const pad = bandPx(borders.right);
    layers.push(...edgeLayers(borders.right, "right"));
    style.paddingRight = pad;
    out.marginRight = `calc(${indent.marginRight ?? "0px"} - ${pad}px)`;
  }
  if (layers.length > 0) {
    style.backgroundImage = layers.map((layer) => layer.image).join(", ");
    style.backgroundSize = layers.map((layer) => layer.size).join(", ");
    style.backgroundPosition = layers.map((layer) => layer.position).join(", ");
    style.backgroundRepeat = "no-repeat";
  }
  return out;
}

/** 分页读的属性值（见 docxPagination.ts）：没有要告诉分页的就不写。 */
export function borderBoxAttr(css: DocxParagraphBorderCss | null): string | undefined {
  if (!css || (css.growPx <= 0 && css.bottomPx <= 0)) return undefined;
  return `${css.growPx} ${css.bottomPx}`;
}
