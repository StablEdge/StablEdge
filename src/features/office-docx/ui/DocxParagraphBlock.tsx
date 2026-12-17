import { useEffect, useRef, type ReactNode } from "react";

import type { DocxBlock } from "../../../generated/commands";
import { LB_ENGINE_ON, LB_FALLBACK, LB_JUSTIFIED_ALIGNS } from "../linebreak/constants";
import { useDocxFontEpoch } from "../linebreak/fontEpoch";
import { useDocxLayoutSettings } from "../linebreak/layoutSettings";
import {
  docxParagraphLines,
  paragraphIndentContext,
  type DocxParagraphLines,
} from "../linebreak/paragraphLines";
import { useDocxCaretRequest } from "../selection/useDocxCaretRequest";
import { paragraphIndentCss } from "./docxIndent";
import { lineHeightValue, type DocxGridSpec } from "./docxLayout";
import type { DocxClipWindow } from "./docxPaginationUnits";
import { readEditableText } from "./docxEditableText";
import { DocxFlowAnchors } from "./DocxFlowAnchors";
import { paragraphHasVisibleImages } from "./docxImageContext";
import { borderBoxAttr, paragraphBorderCss } from "./docxParagraphBorders";
import { afterShadow, paragraphShadingStyle } from "./docxParagraphShading";
import { cssFontFamily } from "./docxFontStack";
import { paragraphBodyNode, paragraphNumberingNode } from "./DocxParagraphContent";
import { paragraphMark } from "./DocxParagraphMark";
import {
  baselineRaiseAttr,
  baselineRaiseStyle,
  naturalLineAttr,
  paragraphBaselineRaisePt,
} from "./docxBaselineShift";
import { paragraphRunLineHeights } from "./docxRunLineHeights";
import { useDocxReviewConfig } from "./review/docxReviewContext";
import { lineScriptText, paragraphChangedAttr } from "./review/docxReviewModel";
import { isViewJoinedParagraph } from "./review/docxReviewVisibility";
import {
  colorValue,
  fontSizeValue,
  primaryRunStyleOf,
  textAlignValue,
  twipsStyle,
} from "./docxRenderStyles";

/** 引擎状态属性（对照台统计用）。开关关闭 / 没有内容区宽度时不写：引擎整体不适用，DOM 与引入前逐字一致。 */
function lineEngineAttr(lines: DocxParagraphLines | null): string | undefined {
  if (!lines) return undefined;
  if (lines.kind === LB_ENGINE_ON) return LB_ENGINE_ON;
  return SILENT_FALLBACKS.has(lines.reason) ? undefined : lines.reason;
}

const SILENT_FALLBACKS: ReadonlySet<string> = new Set([LB_FALLBACK.DISABLED, LB_FALLBACK.NO_WIDTH]);

interface DocxParagraphBlockProps {
  block: Extract<DocxBlock, { kind: "paragraph" }>;
  editable: boolean;
  defaultFontFamily: string | null;
  grid: DocxGridSpec | null;
  clip?: DocxClipWindow | null;
  /** 页首且不加段前的段落（自然排到页首、或前一段以分页符结尾）：分页测量以段落盒顶为页起点。 */
  atPageTop?: boolean;
  /** 页面流里的第一块（不管加不加段前）：组内的带边框段落重画上边框，保留的段前按页首口径。 */
  pageTop?: boolean;
  /** 嵌套内容（文本框里的段落）：不是分页单元、不计块序号、不可编辑。 */
  nested?: boolean;
  /** 段落所在内容区宽度（px，未缩放）：自算断行的行宽来源；没有时退回浏览器断行。 */
  containerWidthPx?: number | null;
  /**
   * 表格单元格里的段落：按单元格内宽走引擎，行距 / 缩进 / 段距与正文同一套；
   * 不是分页单元、不计块序号、不可编辑，用 data-docx-para-id 标识（选区批注、复制引用照旧不含单元格）。
   */
  cell?: boolean;
  /** 单元格段落里的锚定对象（文本框 / 浮动图片，相对本段定位）；正文段落用 DocxFlowAnchors。 */
  cellAnchors?: ReactNode;
  /** 自动调整列宽的表格里：长词整词不断（y5）。 */
  keepWords?: boolean;
  onEditStart: (paragraphId: string) => void;
  onEditEnd: () => void;
  onParagraphChange: (paragraphId: string, text: string) => void;
  blockIndex: number;
}

export function DocxParagraphBlock({
  block,
  editable,
  defaultFontFamily,
  grid,
  clip,
  atPageTop = false,
  pageTop = false,
  nested = false,
  containerWidthPx = null,
  cell = false,
  cellAnchors = null,
  keepWords = false,
  onEditStart,
  onEditEnd,
  onParagraphChange,
  blockIndex,
}: DocxParagraphBlockProps) {
  const paragraphRef = useRef<HTMLParagraphElement & HTMLDivElement>(null);
  const review = useDocxReviewConfig();
  const layoutSettings = useDocxLayoutSettings();
  // 修订模式关：含修订或批注锚点的段落只读（整段重写会冲掉修订）；开：编辑写成 ins / del。
  const inert = nested || cell;
  // 最终状态 / 原始状态下由几段接成的段落也只读（文字不止来自这一段，不能按段落 id 整段回写）。
  const locked = inert || review.isParagraphLocked(block) || isViewJoinedParagraph(block);
  const editing = editable && !locked;
  const changed = review.markup ? paragraphChangedAttr(block) : undefined;
  const paragraphStyle = block.style;
  const primaryRunStyle = primaryRunStyleOf(block.runs, defaultFontFamily);
  const indent = paragraphIndentCss(
    paragraphStyle,
    paragraphIndentContext(block, grid, primaryRunStyle.sizeHalfPt),
  );
  // 排在页首且保留段前：段前要先减去前一段的段后（worker 算好的 pageTopBeforeTwips，y44）。
  const topBefore = paragraphStyle.pageTopBeforeTwips ?? null;
  const beforeTwips = pageTop && topBefore !== null ? topBefore : paragraphStyle.marginTopTwips;
  const marginTopCss = atPageTop ? 0 : (twipsStyle(beforeTwips) ?? 0);
  const borderPageTop = pageTop && clip?.first !== false;
  const borders = paragraphBorderCss(paragraphStyle.borders, indent, borderPageTop);
  // 分页只读测量流里的整段：跨页的片段、不参与排版的副本不带这两个属性。
  const forPagination = !clip && !inert;
  const marginLeft = borders?.marginLeft ?? indent.marginLeft;
  const marginRight = borders?.marginRight ?? indent.marginRight;
  // 网页字体加载完成后重渲染，按真实字宽重排（结果缓存键含 epoch）。
  useDocxFontEpoch();
  // 自算断行：编辑中（含输入法组合）的段落退回浏览器断行，失焦后按新文字重排这一段。
  const lines = docxParagraphLines({
    block,
    view: review.layoutView,
    containerWidthPx,
    grid,
    defaultFontFamily,
    editing,
    nested,
    settings: layoutSettings,
    keepWords,
  });
  const engine = lines?.kind === LB_ENGINE_ON ? lines : null;
  const engineAttr = lineEngineAttr(lines);
  // 混排字体 / 字号的段落：行高逐 run 给（一行的高 = 这一行上各 run 的最大值），其余段落为 null。
  const runHeights = paragraphRunLineHeights(block, review.layoutView, primaryRunStyle, grid);
  const scriptText = lineScriptText(block.runs, block.text, review.layoutView);
  const hasImages = paragraphHasVisibleImages(block.runs, review.layoutView);
  // 行高多出自然行高的部分 WPS 按行距类型放在基线上方或下方，CSS 一律上下均分：用基线上移补差。
  // 只用于行盒由段落行高撑出的段落；逐 run 给行高的混排段、含行内图片的段照旧。
  const raisePt =
    hasImages || (runHeights && runHeights.paragraph !== undefined)
      ? 0
      : paragraphBaselineRaisePt(paragraphStyle, primaryRunStyle, scriptText, grid);
  const raise = baselineRaiseStyle(raisePt);
  // 分页用的自然行高：引擎整体不适用时分页照旧按字形矩形，不写；混排字号的段没有统一的自然行高。
  // 没有字的段（lines 为 null：空段、只有空格）照写：WPS 对它同样看自然行盒的底（y45）。
  const naturalAttr =
    inert || (lines !== null && engineAttr === undefined) || runHeights?.paragraph === 0
      ? undefined
      : naturalLineAttr(paragraphStyle, primaryRunStyle, scriptText);
  // 两端 / 分散对齐由引擎逐字撑满，浏览器只做左对齐；其余对齐照旧。
  const textAlign =
    engine && LB_JUSTIFIED_ALIGNS.includes(paragraphStyle.align)
      ? "left"
      : textAlignValue(paragraphStyle.align);

  // 跨段选区收拢后请求进编辑：光标落在请求的偏移；双击进编辑照旧放段末。
  const caret = useDocxCaretRequest(paragraphRef, {
    editing,
    canStart: !locked,
    start: () => onEditStart(block.id),
  });
  useEffect(() => {
    if (!editing) return;
    const paragraph = paragraphRef.current;
    if (paragraph) caret.enter(paragraph);
  }, [caret, editing]);

  // 单元格段落用 div（与改前的单元格段落一致：里面可能有文本框外框 div）。
  const Tag = cell ? "div" : "p";
  const paragraph = (
    <Tag
      ref={paragraphRef}
      data-docx-unit={clip || inert ? undefined : `p:${block.id}`}
      data-docx-block-id={cell ? undefined : block.id}
      data-docx-para-id={cell ? block.id : undefined}
      data-docx-block-index={inert ? undefined : String(blockIndex)}
      data-docx-locked={locked && !inert ? "" : undefined}
      data-docx-changed={changed}
      data-docx-line-engine={engineAttr}
      data-docx-lines={engine ? String(engine.lineCount) : undefined}
      data-docx-line-raise={baselineRaiseAttr(raisePt)}
      data-docx-line-natural={naturalAttr}
      data-docx-top-before={forPagination ? twipsStyle(topBefore) : undefined}
      data-docx-border-box={forPagination ? borderBoxAttr(borders) : undefined}
      contentEditable={editing}
      suppressContentEditableWarning
      className="outline-none"
      style={{
        position: cellAnchors ? "relative" : undefined,
        textAlign,
        // 跨页续排片段：段前距已计入首片，续片用负 margin 把裁掉的行滚上去。
        marginTop: clip ? -clip.offsetPx : marginTopCss,
        marginBottom: clip ? 0 : (twipsStyle(paragraphStyle.marginBottomTwips) ?? 0),
        // 裁剪窗口里左右外边距由窗口承担（左右边框画在文字区外面，留在段落上会被窗口裁掉）。
        marginLeft: clip && borders ? undefined : marginLeft,
        marginRight: clip && borders ? undefined : marginRight,
        textIndent: indent.textIndent,
        // 段落底纹：跨页片段的段后距由裁剪窗口补（见下）。
        ...paragraphShadingStyle(
          paragraphStyle.shadingColor,
          clip ? null : paragraphStyle.marginBottomTwips,
        ),
        ...borders?.style,
        lineHeight:
          runHeights?.paragraph ??
          lineHeightValue(
            paragraphStyle.lineTwips,
            paragraphStyle.lineRule,
            primaryRunStyle.fontFamily,
            primaryRunStyle.sizeHalfPt,
            scriptText,
            grid,
            paragraphStyle.snapToGrid,
            primaryRunStyle.latinFontFamily,
          ),
        fontFamily: cssFontFamily(primaryRunStyle.fontFamily),
        fontSize: fontSizeValue(primaryRunStyle.sizeHalfPt),
        whiteSpace: engine ? "pre" : "pre-wrap",
        fontKerning: engine ? "none" : undefined,
        fontVariantLigatures: engine ? "none" : undefined,
        // 相邻全角标点的挤压由引擎按 WPS 规则算，浏览器不能再按字体 chws / halt 自行压一次。
        textSpacingTrim: engine ? "space-all" : undefined,
        tabSize: 4,
      }}
      onDoubleClick={() => {
        if (editing || locked) return;
        caret.clear();
        onEditStart(block.id);
      }}
      onBlur={(event) => {
        if (!editing) return;
        onParagraphChange(block.id, readEditableText(event.currentTarget));
        onEditEnd();
      }}
    >
      {cell || !block.anchors?.length ? null : <DocxFlowAnchors block={block} />}
      {paragraphNumberingNode(block, raise)}
      {paragraphBodyNode(block, engine, review, runHeights, raise, hasImages)}
      {paragraphMark(block, review, raise)}
      {cellAnchors}
    </Tag>
  );

  if (!clip) return paragraph;
  // 段落跨页拆分：完整段落渲染在裁剪窗口内（保证换行与编辑文本完整），
  // 只露出属于本页的行区间；margin 由窗口承担（首片保留段前距，末片保留段后距）。
  // 首片在页首重画上边框时比测量流里高出 growPx，窗口跟着加高。
  const clipGrow = borderPageTop ? (borders?.growPx ?? 0) : 0;
  return (
    <div
      data-docx-clip=""
      style={{
        overflow: "hidden",
        height: clip.heightPx + clipGrow,
        marginTop: clip.first ? marginTopCss : 0,
        marginBottom: clip.last ? (twipsStyle(paragraphStyle.marginBottomTwips) ?? 0) : 0,
        marginLeft: borders ? marginLeft : undefined,
        marginRight: borders ? marginRight : undefined,
        boxShadow: clip.last
          ? afterShadow(paragraphStyle.marginBottomTwips, colorValue(paragraphStyle.shadingColor))
          : undefined,
      }}
    >
      {paragraph}
    </div>
  );
}
