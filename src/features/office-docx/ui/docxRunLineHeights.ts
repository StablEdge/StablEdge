import type { CSSProperties } from "react";

import type { DocxBlock } from "../../../generated/commands";
import type { DocxReviewView } from "../constants";
import { naturalLineAttr, paragraphBaselineRaisePt } from "./docxBaselineShift";
import { runImagesVisible } from "./docxImageContext";
import { lineHeightValue, type DocxGridSpec } from "./docxLayout";
import { runReviewDisplay } from "./review/docxReviewModel";
import { rubyExtraPt } from "./docxRuby";

type DocxParagraphModel = Extract<DocxBlock, { kind: "paragraph" }>;
type LineHeight = CSSProperties["lineHeight"];

interface RunFontSource {
  fontFamily?: string | null;
  latinFontFamily?: string | null;
  sizeHalfPt: number | null;
}

interface PrimaryFont {
  fontFamily: string | null | undefined;
  latinFontFamily: string | null | undefined;
  sizeHalfPt: number | null | undefined;
}

/** 一个 run 自己的行盒：行高，以及文字在这个行盒里的基线上移（pt，见 docxBaselineShift；0 = 不移）。 */
export interface DocxRunLineBox {
  lineHeight: LineHeight;
  raisePt: number;
  /** 这个 run 的自然行高（data-docx-line-natural 的值，分页用，见 docxLineBoxes runLineBoxes）；含图片的段不给。 */
  natural?: string;
}

/**
 * 一段里混排不同字体 / 字号时，各 run 自己的行盒。
 * - paragraph：段落 <p> 的 line-height；undefined = 照旧按主 run 算（行盒仍由段落撑出）。
 * - runs：各 run 的行盒；没列出的 run 继承段落。
 */
export interface DocxRunLineHeights {
  paragraph: LineHeight | undefined;
  runs: ReadonlyMap<string, DocxRunLineBox>;
}

const SILENT: DocxRunLineBox = { lineHeight: 0, raisePt: 0 };

const EXACT_RULE = "exact";
const PX_PER_PT = 96 / 72;

/** 自然行高（data-docx-line-natural，px 串）加上注音多出来的高度（pt）。 */
function naturalPlus(natural: string | undefined, extraPt: number): string | undefined {
  if (!natural || !extraPt) return natural;
  return String(Math.round((Number.parseFloat(natural) + extraPt * PX_PER_PT) * 100) / 100);
}

/**
 * WPS 的行高逐行结算：一行的高 = 这一行实际排到的字里各自行高的最大值（y39，宋体 / 仿宋 × 10.5 / 16pt，
 * 无网格与 15.6pt 行网格）——
 * - 只有含大字的那一行变高（10.5pt 段里 2 个 18pt 字：该行 23.35pt，其余行 13.6pt）；大字跨两行时两行都变高；
 * - 行高按这个字实际落到的字体算：东亚槽位 run 里的大号西文按西文字体（宋体 run 里的 18pt Abg 行高 20.7pt）；
 * - 小字、大字号的空格、大字号的段落标记都不改变行高；
 * - 1.5 倍、最小值、行网格按每行各自的自然行高照常结算（15.6pt 网格：小字行 1 格、18pt 字行 2 格）。
 * CSS 里做法：段落自身 line-height 取 0（行盒里不再有整段统一的支柱），每个 run 按自己的字体字号给 line-height，
 * 一行的行盒就是这一行上各 run 行盒的并集。同一字体不同字号的行盒按基线同比例嵌套，并集 = 最大的那个。
 * 多倍行距 / 最小值多出来的高度在基线哪一侧也按 run 各自算（raisePt）：1.5 倍时含大字的行基线在行顶下
 * 「大字的自然基线」处（10.5pt 段里的 18pt 字：行高 35pt、基线 18.1pt），其余行仍是 10.5pt。
 * 最小值是整行结算的（最小值 24pt，含 18pt 字的行仍是 24pt），逐 run 算会让这样的行偏高约 2pt，未处理。
 * 固定值行距每行都一样高：段落照旧，只把与主 run 字体字号不同的 run 设成 0，免得基线对不齐把行盒撑高。
 *
 * 注音 run（docxRuby）总按混排算：自然行高加上注音多出来的高度 E 再结算行距 / 网格，只有含注音的那一行变高；
 * E 加在被注字上方，所以文字在自己的行盒里比居中位置低 E / 2（raisePt 减去 E / 2）。
 * 各 run 字体字号都与主 run 相同、也没有注音（绝大多数段落）时返回 null，DOM 与样式一字不变。
 * 已知不处理：同一个 run 里整行都是西文的那一行（WPS 按西文字体算，比东亚行矮）；w:textAlignment
 * 取 center / top / bottom 时小字在行内的上下位置。
 */
export function paragraphRunLineHeights(
  block: DocxParagraphModel,
  view: DocxReviewView,
  primary: PrimaryFont,
  grid: DocxGridSpec | null,
): DocxRunLineHeights | null {
  const sameAsPrimary = (style: RunFontSource): boolean =>
    (style.fontFamily ?? primary.fontFamily) === primary.fontFamily &&
    (style.sizeHalfPt ?? primary.sizeHalfPt) === primary.sizeHalfPt;
  // 快路径：不分配、不看文字。
  if (block.runs.every((run) => sameAsPrimary(run.style) && !run.ruby)) return null;

  const { lineTwips, lineRule, snapToGrid } = block.style;
  const exact = Boolean(lineTwips) && lineRule === EXACT_RULE;
  const runs = new Map<string, DocxRunLineBox>();
  const blanks: { id: string; box: DocxRunLineBox; points: number }[] = [];
  let mixed = false;
  let pictures = false;
  let minVisible = Number.POSITIVE_INFINITY;
  for (const run of block.runs) {
    const style: RunFontSource = run.style;
    const display = runReviewDisplay(run, view);
    const text = display.text + (display.deletedText ?? "");
    const images = runImagesVisible(run, view) && (run.images?.length ?? 0) > 0;
    const same = sameAsPrimary(style) && !run.ruby;
    if (!text && !images) {
      // 这个视图下没有内容的 run（如最终版里的被删文字）：不参与行高。
      if (!same) runs.set(run.id, SILENT);
      continue;
    }
    if (!same) mixed = true;
    if (exact) {
      if (!same) runs.set(run.id, SILENT);
      continue;
    }
    const font = {
      fontFamily: style.fontFamily ?? primary.fontFamily,
      latinFontFamily: style.latinFontFamily ?? style.fontFamily ?? primary.fontFamily,
      sizeHalfPt: style.sizeHalfPt ?? primary.sizeHalfPt,
    };
    const extraPt = display.text ? rubyExtraPt(run, font, display.text) : 0;
    const value = lineHeightValue(
      lineTwips,
      lineRule,
      font.fontFamily,
      font.sizeHalfPt,
      text,
      grid,
      snapToGrid,
      font.latinFontFamily,
      extraPt,
    );
    // 字号未知时拿不到绝对行高：整段照旧。
    if (typeof value !== "string") return null;
    const points = Number.parseFloat(value);
    // 行内图片坐在基线上，文字上移会把图片一起带走：含图片的 run 不移。
    const shift = images ? 0 : paragraphBaselineRaisePt(block.style, font, text, grid);
    const raisePt = Math.round((shift - extraPt / 2) * 100) / 100;
    if (images) pictures = true;
    const natural = naturalPlus(naturalLineAttr(block.style, font, text), extraPt);
    const box: DocxRunLineBox = { lineHeight: value, raisePt, natural };
    if (!images && text.trim() === "") {
      blanks.push({ id: run.id, box, points });
      continue;
    }
    minVisible = Math.min(minVisible, points);
    runs.set(run.id, box);
  }
  if (!mixed) return null;
  if (exact) return { paragraph: undefined, runs };
  if (!Number.isFinite(minVisible)) return null;
  // 只有空格 / 制表符的 run：比正文矮的照常给行高，比正文高的不让它撑高这一行。
  for (const blank of blanks) {
    runs.set(blank.id, blank.points <= minVisible ? blank.box : SILENT);
  }
  // 行内图片的行高不在 run 的行盒里：这样的段分页照旧按字形矩形。
  if (pictures) for (const box of runs.values()) if (box.natural) box.natural = undefined;
  return { paragraph: 0, runs };
}
