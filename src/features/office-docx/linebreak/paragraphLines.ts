import type { DocxBlock } from "../../../generated/commands";
import type { DocxReviewView } from "../constants";
import { anchorFlowOf } from "../ui/docxAnchorGeometry";
import {
  gridCharExtraPt,
  indentSizeOfRuns,
  paragraphIndentPx,
  type DocxIndentContext,
} from "../ui/docxIndent";
import type { DocxGridSpec } from "../ui/docxLayout";
import { cssFontFamily } from "../ui/docxFontStack";
import { numberingTextOf, primaryRunStyleOf } from "../ui/docxRenderStyles";
import { measureChars } from "./charMeasure";
import {
  DOCX_LINE_ENGINE_ENABLED,
  LB_DISTRIBUTE_ALIGN,
  LB_FALLBACK,
  LB_JUSTIFIED_ALIGNS,
  type DocxLineFallback,
} from "./constants";
import { docxFontEpoch } from "./fontEpoch";
import {
  docxCompatMode,
  docxCompressPunctuation,
  docxHangingPunctuation,
  docxPunctuationKerning,
  type DocxLayoutSettingsInput,
} from "./layoutSettings";
import { isNewline, isTab } from "./chars";
import { breakLines, type LbTabWidth } from "./lineBreaker";
import type { LbBreakFlags } from "./lineSqueeze";
import { buildLineItems, type LbItem, type LbItemFlags } from "./lineItems";
import { planLines, type LbLinePlan } from "./linePlan";
import { collectParagraphChars, PX_PER_PT, type LbRunPart } from "./paragraphChars";
import { resolveTab, tabFollowWidth, tabSetupOf, type LbTabSetupInput } from "./tabStops";

type DocxParagraphModel = Extract<DocxBlock, { kind: "paragraph" }>;

/** 编号前缀 span 的右边距（em，与 DocxParagraphBlock 渲染一致）。 */
const NUMBERING_GAP_EM = 0.5;

/**
 * 一个字的落版：extra = letter-spacing（px；制表符就是它的宽度）；hang = 悬挂标点要从行宽里退回的宽度
 * （0 = 不悬挂）；br = 在它前面换行；leader = 制表符的前导符；brAfter = 段末的文字换行后补一个空行。
 * 字符缩放（w:w）的字另带 scale 和 advance：这种字画在横向缩放的盒子里（见 docxLineText），
 * extra / hang 是盒子里缩放前的量，advance 是缩放后实际占的宽度（盒子据此把多占或少占的宽度找补回来）。
 */
export interface LbCharLayout {
  extra: number;
  hang: number;
  br: boolean;
  leader?: string | null;
  brAfter?: boolean;
  scale?: number;
  advance?: number;
}

export type LbRunLayout = Record<LbRunPart, LbCharLayout[]>;

export type DocxParagraphLines =
  | { kind: "on"; lineCount: number; runs: ReadonlyMap<string, LbRunLayout>; plans: LbLinePlan[] }
  | { kind: "off"; reason: DocxLineFallback };

export interface DocxParagraphLineInput {
  block: DocxParagraphModel;
  view: DocxReviewView;
  /** 段落所在内容区宽度（px，未缩放）；未知时退回。 */
  containerWidthPx: number | null | undefined;
  grid: DocxGridSpec | null;
  defaultFontFamily: string | null;
  /** 正在编辑（输入法组合期间不重排）。 */
  editing: boolean;
  /** 文本框里的嵌套段落（暂不接入；单元格段落不算嵌套，按单元格内宽排）。 */
  nested: boolean;
  /** 本段所属文档的 settings.xml 排版设置（随文档下传，不走全局）。 */
  settings: DocxLayoutSettingsInput;
  /** 自动调整列宽的表格里：放不下的长词整词留在一行（y5）。缺省 false。 */
  keepWords?: boolean;
}

/** 段落缩进的上下文（与 DocxParagraphBlock 的 CSS 缩进同一来源，保证行宽与 DOM 一致）。 */
export function paragraphIndentContext(
  block: DocxParagraphModel,
  grid: DocxGridSpec | null,
  primarySizeHalfPt: number | null | undefined,
): DocxIndentContext {
  return {
    defaultSizeHalfPt: grid?.defaultSizeHalfPt,
    paragraphSizeHalfPt: indentSizeOfRuns(block.runs) ?? primarySizeHalfPt,
    gridType: grid?.type,
    gridCharSpace: grid?.charSpace,
    numbered: Boolean(numberingTextOf(block)),
  };
}

const off = (reason: DocxLineFallback): DocxParagraphLines => ({ kind: "off", reason });
const TWIPS_PER_PT = 20;
const INVISIBLE_RE = /^[\s\u3000]$/u;

/** 有可见字的行数（与对照台自检同口径：只有文字换行 / 空格 / tab 的空行不计）。 */
function visibleLineCount(items: readonly LbItem[], plans: readonly LbLinePlan[]): number {
  return plans.filter((plan) => {
    for (let i = plan.start; i < plan.end; i += 1)
      if (!INVISIBLE_RE.test(items[i]!.ch)) return true;
    return false;
  }).length;
}

/** 制表符结算：width 供断行器回调；failed = 最后一次结算失败的 tab（停靠点越过行尾，未实测）。 */
function resolveTabs(items: readonly LbItem[], input: LbTabSetupInput) {
  if (!items.some((item) => isTab(item.ch))) {
    return {
      width: undefined,
      failed: new Set<number>(),
      leaders: new Map<number, string | null>(),
    };
  }
  const setup = tabSetupOf(input);
  if (!setup) return null;
  const failed = new Set<number>();
  const leaders = new Map<number, string | null>();
  const width: LbTabWidth = (index, line, x) => {
    const result = resolveTab(setup, line, x, tabFollowWidth(items, index));
    if (!result) {
      failed.add(index);
      return 0;
    }
    failed.delete(index);
    leaders.set(index, result.leader);
    return result.width;
  };
  return { width, failed, leaders };
}
const enabled = (value: boolean | null | undefined): boolean => value !== false;

function hasFloat(block: DocxParagraphModel): boolean {
  return (block.anchors ?? []).some((anchor) => anchorFlowOf(anchor) === "float");
}

/** 编号前缀宽度（px）：编号文字按段落字体量宽 + 右边距；含 tab 时退回。 */
function numberingWidth(
  text: string | null,
  family: string | undefined,
  sizePx: number,
): number | DocxLineFallback {
  if (!text) return 0;
  if (text.includes("\t")) return LB_FALLBACK.TAB;
  if (!family) return LB_FALLBACK.UNMEASURABLE;
  const font = { family, sizePx, bold: false, italic: false };
  const widths = measureChars(Array.from(text, (ch) => ({ font, ch })));
  return widths.reduce((sum, w) => sum + w, 0) + NUMBERING_GAP_EM * sizePx;
}

function computeLines(input: DocxParagraphLineInput): DocxParagraphLines | null {
  const { block, grid } = input;
  const primary = primaryRunStyleOf(block.runs, input.defaultFontFamily);
  const style = block.style;
  const context = paragraphIndentContext(block, grid, primary.sizeHalfPt);
  // <p> 没写字号时继承页面默认字号（DocxPageRenderer 的 contentFontStyle）。
  const paragraphSize = primary.sizeHalfPt ?? grid?.defaultSizeHalfPt ?? null;
  const collected = collectParagraphChars(block.runs, input.view, {
    fontFamily: primary.fontFamily,
    sizeHalfPt: paragraphSize,
    gridExtraPt: gridCharExtraPt(context),
  });
  if (typeof collected === "string") return off(collected);
  if (collected.chars.every((c) => c.ch.trim() === "")) return null;
  if (!paragraphSize) return off(LB_FALLBACK.UNMEASURABLE);
  const emPx = (paragraphSize / 2) * PX_PER_PT;
  const prefix = numberingWidth(numberingTextOf(block), cssFontFamily(primary.fontFamily), emPx);
  if (typeof prefix === "string") return off(prefix);

  const width = input.containerWidthPx ?? 0;
  const indent = paragraphIndentPx(block.style, context, emPx);
  const rest = width - indent.left - indent.right;
  const lineWidths = [rest - indent.first - prefix, rest];
  const compress = docxCompressPunctuation(input.settings);
  const itemFlags: LbItemFlags = {
    autoSpaceDE: enabled(style.autoSpaceDE),
    autoSpaceDN: enabled(style.autoSpaceDN),
    compress,
    kernPunct: docxPunctuationKerning(input.settings),
  };
  const sizeHalfPt = indentSizeOfRuns(block.runs) ?? paragraphSize;
  // 挤压容量的单位是横向的 em：第一个字带字符缩放时跟着缩放（与 lineItems 的 size 同口径）。
  const firstScale = collected.chars.find((c) => !isTab(c.ch) && !isNewline(c.ch))?.scale ?? 1;
  const breakFlags: LbBreakFlags = {
    overflow: enabled(style.overflowPunct) && docxHangingPunctuation(input.settings),
    asciiOverflow: enabled(style.overflowPunct),
    kinsoku: enabled(style.kinsoku),
    compress,
    justified: LB_JUSTIFIED_ALIGNS.includes(block.style.align),
    compat: docxCompatMode(input.settings),
    sizePx: (sizeHalfPt / 2) * PX_PER_PT * firstScale,
    keepWords: input.keepWords === true,
  };
  const items = buildLineItems(collected.chars, itemFlags);
  const tabs = resolveTabs(items, {
    tabs: style.tabs,
    defaultTabStopTwips: input.settings?.defaultTabStopTwips,
    twipsToPx: PX_PER_PT / TWIPS_PER_PT,
    indent,
    prefix,
    lineWidths: [lineWidths[0]!, lineWidths[1]!],
  });
  if (!tabs) return off(LB_FALLBACK.TAB);
  const starts = breakLines(items, lineWidths, breakFlags, tabs.width);
  if (tabs.failed.size > 0) return off(LB_FALLBACK.TAB);
  const plans = planLines(items, starts, lineWidths, breakFlags, {
    distribute: block.style.align === LB_DISTRIBUTE_ALIGN,
    keepEndSpaces: style.wordWrap === false,
  });

  const runs = new Map<string, LbRunLayout>();
  for (const [runId, lengths] of collected.partLengths) {
    runs.set(runId, {
      text: Array.from({ length: lengths.text }, () => ({ extra: 0, hang: 0, br: false })),
      deleted: Array.from({ length: lengths.deleted }, () => ({ extra: 0, hang: 0, br: false })),
    });
  }
  plans.forEach((plan, line) => {
    for (let i = plan.start; i < plan.end; i += 1) {
      const source = collected.sources[i]!;
      const layout = runs.get(source.runId)![source.part][source.index]!;
      layout.extra = plan.extras[i - plan.start]!;
      const scale = collected.chars[i]!.scale;
      if (scale !== undefined) {
        layout.scale = scale;
        layout.advance = items[i]!.dom + layout.extra;
        layout.extra = layout.advance / scale - items[i]!.dom;
      }
      // 文字换行自己就是换行（white-space: pre），它后面的行不再插引擎换行。
      layout.br = line > 0 && i === plan.start && !isNewline(items[i - 1]!.ch);
      if (plan.hang === i) layout.hang = items[i]!.dom + layout.extra;
      if (isTab(items[i]!.ch)) layout.leader = tabs.leaders.get(i) ?? null;
    }
  });
  // 段末的文字换行在 WPS 里另占一个空行（y16 trailing）；浏览器 pre 里末尾 \n 不出空行，补一个引擎换行。
  const lastIndex = items.length - 1;
  if (lastIndex >= 0 && isNewline(items[lastIndex]!.ch)) {
    const source = collected.sources[lastIndex]!;
    runs.get(source.runId)![source.part][source.index]!.brAfter = true;
  }
  return { kind: "on", lineCount: visibleLineCount(items, plans), runs, plans };
}

const cache = new WeakMap<DocxParagraphModel, Map<string, DocxParagraphLines | null>>();
let engineEnabled = DOCX_LINE_ENGINE_ENABLED;

/** 运行时覆盖集中开关（测试两条路径、对照台整体退回）；null 恢复缺省值。 */
export function setDocxLineEngineEnabled(value: boolean | null): void {
  engineEnabled = value ?? DOCX_LINE_ENGINE_ENABLED;
}

/** 集中开关的当前值：关闭时单元格也退回引入引擎前的逐 run 渲染（DOM 逐字一致）。 */
export function docxLineEngineEnabled(): boolean {
  return engineEnabled;
}

/**
 * 段落的自算断行结果（乙路线）：on = 按 WPS 规则算好的逐行落版；off = 退回浏览器断行（附原因）；
 * null = 没有可见文字（空段照旧渲染）。结果按 段落对象 × 视图 × 宽度 × 文档设置 缓存。
 */
export function docxParagraphLines(input: DocxParagraphLineInput): DocxParagraphLines | null {
  if (!engineEnabled) return off(LB_FALLBACK.DISABLED);
  if (input.nested) return off(LB_FALLBACK.NESTED);
  if (input.editing) return off(LB_FALLBACK.EDITING);
  if (!input.containerWidthPx || input.containerWidthPx <= 0) return off(LB_FALLBACK.NO_WIDTH);
  if (hasFloat(input.block)) return off(LB_FALLBACK.FLOAT);
  const grid = input.grid;
  const key = [
    input.view,
    input.containerWidthPx,
    input.defaultFontFamily,
    grid?.type,
    grid?.charSpace,
    grid?.defaultSizeHalfPt,
    docxCompatMode(input.settings),
    docxCompressPunctuation(input.settings),
    docxPunctuationKerning(input.settings),
    docxHangingPunctuation(input.settings),
    input.settings?.defaultTabStopTwips,
    input.keepWords === true,
    // 网页字体加载完成后字宽会变（见 fontEpoch.ts）。
    docxFontEpoch(),
  ].join("|");
  let byKey = cache.get(input.block);
  if (!byKey) {
    byKey = new Map();
    cache.set(input.block, byKey);
  }
  if (!byKey.has(key)) byKey.set(key, computeLines(input));
  return byKey.get(key) ?? null;
}
