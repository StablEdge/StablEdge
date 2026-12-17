/**
 * 段落 / run 解析（纯解析，无 React）。
 *
 * 从 pptxModel 抽出，便于文本框（p:sp）与表格单元格（a:tc）共用同一段落内核
 * （DRY），且避免 pptxModel ↔ pptxTable 因复用 parseParagraph 形成循环依赖。
 */
import { PPTX_ALIGN, type PptxAlign } from "../constants";
import { colorFromContainer, type PptxTheme } from "./pptxTheme";
import type { InheritedStyle } from "./pptxLayout";
import {
  alignAttr,
  firstByTag,
  intAttr,
  mergeParagraphMetrics,
  mergeRunDefaults,
  parseParagraphMetrics,
  parseRunDefaults,
  parseShapeStyleDefaults,
  type PptxParagraphMetrics,
  type PptxShadow,
} from "./pptxOoxmlStyle";

export interface PptxRunStyle {
  fontFamily: string | null;
  fontSizeHpt: number | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  colorHex: string | null;
  shadow: PptxShadow | null;
}

export interface PptxRun {
  id: string;
  text: string;
  style: PptxRunStyle;
  /** 来自 a:br 的段内强制换行（文本固定为 "\n"，不可作为普通文本编辑）。 */
  isBreak?: boolean;
}

export interface PptxParagraph {
  id: string;
  align: PptxAlign;
  bullet: boolean;
  bulletColorHex: string | null;
  metrics: PptxParagraphMetrics;
  runs: PptxRun[];
}

/** 按段落 level 取占位符继承样式；无占位符上下文（如表格单元格）恒返回 null。 */
export type InheritFor = (level: number) => InheritedStyle | null;

export function normalizeAlign(raw: string | null): PptxAlign {
  switch (raw) {
    case PPTX_ALIGN.CENTER:
      return PPTX_ALIGN.CENTER;
    case PPTX_ALIGN.RIGHT:
      return PPTX_ALIGN.RIGHT;
    case PPTX_ALIGN.JUSTIFY:
      return PPTX_ALIGN.JUSTIFY;
    default:
      return PPTX_ALIGN.LEFT;
  }
}

function parseRunStyle(
  rPr: Element | null,
  theme: PptxTheme,
  paragraphDefaults: Element | null,
  endParaDefaults: Element | null,
  shapeDefaults: Element | null,
  inherited: InheritedStyle | null,
): PptxRunStyle {
  const defaults = mergeRunDefaults(
    parseRunDefaults(rPr, theme),
    parseRunDefaults(paragraphDefaults, theme),
    parseRunDefaults(endParaDefaults, theme),
    parseShapeStyleDefaults(shapeDefaults, theme),
    inherited
      ? {
          fontFamily: inherited.fontFamily,
          fontSizeHpt: inherited.fontSizeHpt,
          bold: inherited.bold,
          italic: inherited.italic,
          underline: null,
          colorHex: inherited.colorHex,
          shadow: inherited.shadow,
        }
      : null,
  );
  return {
    fontFamily: defaults.fontFamily,
    fontSizeHpt: defaults.fontSizeHpt,
    bold: defaults.bold ?? false,
    italic: defaults.italic ?? false,
    underline: defaults.underline ?? false,
    colorHex: defaults.colorHex,
    shadow: defaults.shadow,
  };
}

export function parseParagraph(
  p: Element,
  idPrefix: string,
  theme: PptxTheme,
  shapeDefaults: Element | null,
  inheritFor: InheritFor,
): PptxParagraph {
  const pPr = firstByTag(p, "a:pPr");
  const level = intAttr(pPr, "lvl") ?? 0;
  const inherited = inheritFor(level);
  const paragraphDefaults = pPr ? firstByTag(pPr, "a:defRPr") : null;
  const endParaDefaults = firstByTag(p, "a:endParaRPr");

  const runStyleOf = (rPr: Element | null): PptxRunStyle =>
    parseRunStyle(rPr, theme, paragraphDefaults, endParaDefaults, shapeDefaults, inherited);

  // P0：按 a:p 子节点顺序遍历，a:r 为文本 run，a:br 转成换行 run（"\n"），保留交错顺序。
  // PowerPoint 的 run 无兄弟继承：缺省 rPr 的 run/br 走「段/占位符/主题默认」，
  // 不沿用相邻 run 的显式样式（否则会把 b="0" 灰色行后无 rPr 的默认深色行错染成灰细体）。
  const runs: PptxRun[] = [];
  for (let i = 0; i < p.children.length; i += 1) {
    const child = p.children[i];
    if (child.localName === "r") {
      const style = runStyleOf(firstByTag(child, "a:rPr"));
      runs.push({
        id: `${idPrefix}-r${i}`,
        text: firstByTag(child, "a:t")?.textContent ?? "",
        style,
      });
    } else if (child.localName === "br") {
      const style = runStyleOf(firstByTag(child, "a:rPr"));
      runs.push({ id: `${idPrefix}-r${i}`, text: "\n", style, isBreak: true });
    }
  }
  if (runs.length === 0) {
    runs.push({ id: `${idPrefix}-r0`, text: "", style: runStyleOf(endParaDefaults) });
  }

  const algnRaw = pPr?.getAttribute("algn") ?? null;
  const bullet =
    pPr && firstByTag(pPr, "a:buNone")
      ? false
      : pPr && firstByTag(pPr, "a:buChar")
        ? true
        : (inherited?.bullet ?? false);
  const ownBulletColor = pPr ? colorFromContainer(firstByTag(pPr, "a:buClr"), theme) : null;
  return {
    id: idPrefix,
    align:
      algnRaw !== null
        ? normalizeAlign(algnRaw)
        : (alignAttr(pPr) ?? inherited?.align ?? PPTX_ALIGN.LEFT),
    bullet,
    bulletColorHex: ownBulletColor ?? inherited?.bulletColorHex ?? null,
    metrics: mergeParagraphMetrics(parseParagraphMetrics(pPr), inherited?.metrics ?? null),
    runs,
  };
}
