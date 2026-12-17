import type { DocxRun } from "../../../generated/commands";
import { CSS_PX_PER_INCH, type DocxReviewView } from "../constants";
import { runImagesVisible } from "../ui/docxImageContext";
import {
  cssFontFamily,
  fontSlotOf,
  paragraphSpaceEdges,
  splitFontSegments,
  type DocxSpaceEdges,
} from "../ui/docxFontStack";
import { runReviewDisplay } from "../ui/review/docxReviewModel";
import { vertAlignScale } from "../ui/docxVertAlign";
import { boldScaleOf, scaleOf, scaledAdvance, synthBold } from "./charAdvance";
import {
  layoutAdvances,
  measureChars,
  measureKerns,
  type LbFontKey,
  type LbKernRequest,
  type LbMeasureRequest,
} from "./charMeasure";
import { isEastAsianSlot, isNewline, isTab, isWide } from "./chars";
import {
  LB_CLUSTER_CHAR_RE,
  LB_FALLBACK,
  LB_HANG_LANG_RE,
  LB_RUN_SPACING_FACTOR,
  type DocxLineFallback,
} from "./constants";
import type { LbChar } from "./lineItems";
import type { LbCharSource, LbParagraphFont, LbRunPart } from "./paragraphCharTypes";
import { applyRubyUnits, rubyMeasureRequests } from "./rubyChars";

export type { LbCharSource, LbParagraphFont, LbRunPart } from "./paragraphCharTypes";

/**
 * 段落文字 → 逐字（码位）量宽：字体、字号、字重与 DocxRunSpan 的渲染逐条一致（同一套槽位切分与继承），
 * 再按 WPS 规则把浏览器步进换成 WPS 步进（合成粗体、字符缩放、字符网格、字符间距）。
 */

export const PX_PER_PT = CSS_PX_PER_INCH / 72;
const TWIPS_PER_PT = 20;
const isControl = (ch: string): boolean => isTab(ch) || isNewline(ch);

export interface LbParagraphChars {
  chars: LbChar[];
  sources: LbCharSource[];
  /** 每个 run 每部分的码位数（渲染时按此切分）。 */
  partLengths: Map<string, Record<LbRunPart, number>>;
}

interface PendingChar {
  ch: string;
  font: LbFontKey;
  fontName: string;
  bold: boolean;
  hint: string | null;
  spacingPx: number;
  /** 字符缩放（w:w ÷ 100；没写为 1）。 */
  scale: number;
  noHang: boolean;
  noKern: boolean;
  /** 字符属性关掉了网格对齐：不按字符网格加宽。 */
  noGrid: boolean;
  source: LbCharSource;
}

/** 渲染时这个字落在哪个字体上（与 DocxRunSpan.renderRunText 的继承链一致）。 */
function effectiveFontName(
  run: DocxRun,
  segFont: string | null,
  paragraph: LbParagraphFont,
): string | null {
  const runFont = run.style.fontFamily ?? null;
  if (segFont !== runFont && segFont !== null) return segFont;
  return runFont ?? paragraph.fontFamily ?? null;
}

function runReason(run: DocxRun, view: DocxReviewView): DocxLineFallback | null {
  if (runImagesVisible(run, view) && (run.images?.length ?? 0) > 0) return LB_FALLBACK.IMAGE;
  return null;
}

function partChars(
  run: DocxRun,
  part: LbRunPart,
  text: string,
  paragraph: LbParagraphFont,
  out: PendingChar[],
  edges: DocxSpaceEdges | undefined,
): DocxLineFallback | null {
  const style = run.style;
  const sizeHalfPt = style.sizeHalfPt ?? paragraph.sizeHalfPt;
  const hint = style.fontHint ?? null;
  const spacingPx =
    ((style.characterSpacingTwips ?? 0) * LB_RUN_SPACING_FACTOR * PX_PER_PT) / TWIPS_PER_PT;
  const lang = style.langEastAsia;
  const noHang = typeof lang === "string" && lang !== "" && !LB_HANG_LANG_RE.test(lang);
  // w:kern = 字号不小于 val 半磅时调字距；相邻标点挤压只在它生效时做（r16：kern=28 时 10.5pt 不挤、16pt 挤）。
  const kern = style.kernHalfPt ?? 0;
  const noKern = !(kern > 0 && sizeHalfPt != null && sizeHalfPt >= kern);
  const noGrid = style.snapToGrid === false;
  const scale = scaleOf(style.characterScale);
  let index = 0;
  for (const seg of splitFontSegments(run, text, edges)) {
    const fontName = effectiveFontName(run, seg.font, paragraph);
    const family = cssFontFamily(fontName, seg.latin);
    for (const ch of seg.text) {
      if (LB_CLUSTER_CHAR_RE.test(ch)) return LB_FALLBACK.CLUSTER;
      if (!isControl(ch) && fontSlotOf(ch, hint) === "cs") return LB_FALLBACK.COMPLEX_SCRIPT;
      if (!family || !fontName || !sizeHalfPt) return LB_FALLBACK.UNMEASURABLE;
      const font = {
        family,
        // 上标 / 下标按缩小后的字号量宽（与 DocxRunSpan 内层 span 一致，见 docxVertAlign）。
        sizePx: (sizeHalfPt / 2) * PX_PER_PT * vertAlignScale(style),
        bold: Boolean(style.bold),
        italic: Boolean(style.italic),
      };
      out.push({
        ch,
        font,
        fontName,
        bold: font.bold,
        hint,
        spacingPx,
        scale,
        noHang,
        noKern,
        noGrid,
        source: { runId: run.id, part, index },
      });
      index += 1;
    }
  }
  return null;
}

interface PendingParagraph {
  pending: PendingChar[];
  partLengths: Map<string, Record<LbRunPart, number>>;
}

function pendingParagraph(
  runs: readonly DocxRun[],
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): PendingParagraph | DocxLineFallback {
  const pending: PendingChar[] = [];
  const partLengths = new Map<string, Record<LbRunPart, number>>();
  // 半角空格取哪个字体要看跨 run 的邻字（y29）：与 DocxParagraphBlock 渲染用同一份。
  const spaceEdges = paragraphSpaceEdges(runs, view);
  for (const run of runs) {
    const reason = runReason(run, view);
    if (reason) return reason;
    const display = runReviewDisplay(run, view);
    const edges = spaceEdges?.get(run.id);
    const before = pending.length;
    const textReason = partChars(run, "text", display.text, paragraph, pending, edges?.text);
    if (textReason) return textReason;
    const textCount = pending.length - before;
    const deleted = display.deletedText ?? "";
    const deletedReason = partChars(run, "deleted", deleted, paragraph, pending, edges?.deleted);
    if (deletedReason) return deletedReason;
    partLengths.set(run.id, { text: textCount, deleted: pending.length - before - textCount });
  }
  return { pending, partLengths };
}

/** 量字请求：每个非控制字一条；无粗体字面的东亚字体加粗字再量一次常规字宽（排在后面）。 */
function measureRequestsOf(pending: readonly PendingChar[]): LbMeasureRequest[] {
  const measured = pending.filter((c) => !isControl(c.ch));
  const requests: LbMeasureRequest[] = measured.map((c) => ({ font: c.font, ch: c.ch }));
  const regular: LbMeasureRequest[] = measured
    .filter(synthBold)
    .map((c) => ({ font: { ...c.font, bold: false }, ch: c.ch }));
  return [...requests, ...regular];
}

/**
 * 字偶间距（y28）：run 的 w:kern 生效时，WPS 按字体自带的字偶调整算行宽（Times New Roman / Calibri × 10.5 / 16pt：
 * 关掉 w:kern 后「放得下」的界线回到逐字步进之和，开着时 Calibri 普通英文窄 0.6–1.2pt、大写 AV / To / Wa 一类窄 2.7pt 以上）。
 * 只对同一 run、同一字体里相邻的两个西文槽位的字做（落在西文字体上的弯引号也算：y25 法文 l’élève）；调整量记在前一个字上。
 * 返回要调整的前字下标。
 */
function kernIndexes(pending: readonly PendingChar[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < pending.length; i += 1) {
    const a = pending[i]!;
    const b = pending[i + 1]!;
    if (a.noKern || b.noKern || isControl(a.ch) || isControl(b.ch)) continue;
    if (isEastAsianSlot(a.ch, a.hint) || isEastAsianSlot(b.ch, b.hint)) continue;
    if (a.font.family !== b.font.family) continue;
    if (a.source.runId === b.source.runId && a.source.part === b.source.part) out.push(i);
  }
  return out;
}

const kernRequestsOf = (pending: readonly PendingChar[], at: readonly number[]): LbKernRequest[] =>
  at.map((i) => ({ font: pending[i]!.font, pair: pending[i]!.ch + pending[i + 1]!.ch }));

/**
 * 这一段要量的字与字偶（与 collectParagraphChars 同一套字体继承）：供整篇预先一次量完（charPrefetch）。
 * 段落会退回浏览器断行时两样都为空。
 */
export function paragraphMeasureRequests(
  runs: readonly DocxRun[],
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): { chars: LbMeasureRequest[]; kerns: LbKernRequest[] } {
  const collected = pendingParagraph(runs, view, paragraph);
  if (typeof collected === "string") return { chars: [], kerns: [] };
  const { pending } = collected;
  return {
    chars: [...measureRequestsOf(pending), ...rubyMeasureRequests(runs, view, paragraph)],
    kerns: kernRequestsOf(pending, kernIndexes(pending)),
  };
}

export function collectParagraphChars(
  runs: readonly DocxRun[],
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): LbParagraphChars | DocxLineFallback {
  const collected = pendingParagraph(runs, view, paragraph);
  if (typeof collected === "string") return collected;
  const { pending, partLengths } = collected;
  const measureRequests = measureRequestsOf(pending);
  const widths = measureChars(measureRequests);
  // 浏览器取整了步进的字（y32：宋体 11pt 15px）断行按设计宽度；dom 仍是浏览器实际步进，差额由落版补上。
  const naturals = layoutAdvances(measureRequests, widths);
  const count = measureRequests.length - pending.filter(synthBold).length;
  const doms = widths.slice(0, count);
  // 只有空白的段不算量不到：照常返回，由调用方按「没有可见文字」处理（空段照旧渲染）。
  const blank = pending.every((c) => c.ch.trim() === "");
  if (!blank && doms.length > 0 && doms.every((w) => w <= 0)) return LB_FALLBACK.UNMEASURABLE;
  let domIndex = 0;
  let regularIndex = count;
  const gridExtraPx = paragraph.gridExtraPt * PX_PER_PT;
  const kernAt = kernIndexes(pending);
  const kerns: number[] = [];
  measureKerns(kernRequestsOf(pending, kernAt)).forEach((adjust, k) => {
    kerns[kernAt[k]!] = adjust;
  });
  const chars: LbChar[] = pending.map((c, i) => {
    if (isControl(c.ch)) return { ch: c.ch, dom: 0, base: 0, size: c.font.sizePx, hint: c.hint };
    const natural = naturals[domIndex] ?? 0;
    const dom = doms[domIndex++] ?? 0;
    let base = synthBold(c) ? (naturals[regularIndex++] ?? natural) * boldScaleOf(c) : natural;
    base += kerns[i] ?? 0;
    base = scaledAdvance(base, c);
    if (isWide(c.ch) && !c.noGrid) base += gridExtraPx;
    // 步进不会因负字距变成负数：浏览器把负步进画成 0 宽，WPS 断行同样按 0 计（w_eced6765 p6 / p17：
    // 宋体 12pt 空格 8px、字距 −107 twips × 2 = −14.27px，按负宽算会多排一个字）。
    base = Math.max(0, base + c.spacingPx);
    return {
      ch: c.ch,
      dom,
      base,
      size: c.font.sizePx,
      hint: c.hint,
      noHang: c.noHang,
      noKern: c.noKern,
      scale: c.scale === 1 ? undefined : c.scale,
    };
  });
  const sources = pending.map((c) => c.source);
  // 注音 run 整个不拆、宽度取被注字与注音里宽的那个（rubyChars）。
  applyRubyUnits(chars, sources, runs, view, paragraph);
  return { chars, sources, partLengths };
}
