import type { DocxTableFloat } from "../../../generated/commands";
import { twipsToPx } from "./docxLayout";
import type { MeasuredUnit } from "./docxPaginationUnits";

/**
 * 浮动表格（w:tblpPr，竖向按页面 / 版心定位）怎么排，WPS 实测（x1–x13，单位 pt，A4、上下边距 72）：
 * - 表格在本页放得下：不占正文流，画在定位的 y 处；后面的正文先填表格上方的空白，再接到表格下方
 *   （x13：表在 338.6，后文从 199 排到表顶、表底之后接着排；x10 / x12 同）。
 * - 表格开始处已经过了定位的 y、而从这里起本页放不下整张表：整张表挪到下一页再按同一个 y 定位（x3、x12）。
 *   放得下时照行内表格排在原处（x1：表格起点比 y 低 1.5pt；WPS 把表画在 y、被压住的前文末行挪到表下，
 *   这里没做这一步，只差那一行）。
 * - 整页都放不下的高表格：照行内表格跨页排（续片照常从下一页顶部接），只把本页这一片往下挪着画，
 *   挪到定位的 y，但不超出纸面底边（x2：338.6；x11：定位 304.5，这一片高 561.6，画在 842 − 561.6 = 280.4；
 *   x4：挪到下一页后画在 155）。
 * 竖向随文字定位（vertAnchor=text）或写的是行内（tblpYSpec=inline）时照行内表格排。
 */

/** 页面的上下页边（px）：正文区顶到纸面顶、正文区底到纸面底。 */
export interface DocxPageInsets {
  top: number;
  bottom: number;
}

export type DocxFloatPlan =
  /** 照行内表格排。 */
  | { kind: "inline" }
  /** 整张表挪到下一页再定。 */
  | { kind: "nextPage" }
  /** 不占正文流，画在 top；正文跳过 [bandTop, bandBottom]（正文区坐标）。 */
  | { kind: "wrap"; top: number; bandTop: number; bandBottom: number }
  /** 照行内表格跨页排，本页这一片往下挪着画，最多挪 want。 */
  | { kind: "shift"; want: number };

const px = (twips: number | null | undefined): number => (twips ? twipsToPx(twips) : 0);

/** 表顶在正文区里的 y（px，正文区顶 = 0）；null = 不按页面 / 版心定位。 */
export function floatTargetTop(
  float: DocxTableFloat,
  heightPx: number,
  contentHeightPx: number,
  insets: DocxPageInsets,
): number | null {
  const anchor = float.vAnchor;
  if (anchor !== "page" && anchor !== "margin") return null;
  const boxTop = anchor === "page" ? -insets.top : 0;
  const boxHeight =
    anchor === "page" ? insets.top + contentHeightPx + insets.bottom : contentHeightPx;
  switch (float.yAlign) {
    case "inline":
      return null;
    case "top":
      return boxTop;
    case "center":
      return boxTop + (boxHeight - heightPx) / 2;
    case "bottom":
      return boxTop + boxHeight - heightPx;
    default:
      return boxTop + px(float.yTwips);
  }
}

/**
 * 表格开始处（正文区 y = cursor）该怎么排，见文件头。atFreshPage：已经为它挪过一页（不再挪）。
 */
export function planFloat(
  float: DocxTableFloat,
  heightPx: number,
  cursor: number,
  contentHeightPx: number,
  insets: DocxPageInsets,
  atFreshPage: boolean,
): DocxFloatPlan {
  const target = floatTargetTop(float, heightPx, contentHeightPx, insets);
  if (target === null) return { kind: "inline" };
  if (target < cursor) {
    if (atFreshPage || cursor + heightPx <= contentHeightPx) return { kind: "inline" };
    return { kind: "nextPage" };
  }
  if (target + heightPx <= contentHeightPx) {
    return {
      kind: "wrap",
      top: target,
      bandTop: target - px(float.topFromTextTwips),
      bandBottom: target + heightPx + px(float.bottomFromTextTwips),
    };
  }
  return { kind: "shift", want: target - cursor };
}

/** 跨页的首片往下挪多少：最多 want，片底不超出纸面底边（fragmentBottom 是正文区坐标）。 */
export function floatShiftPx(
  want: number,
  fragmentBottom: number,
  contentHeightPx: number,
  insets: DocxPageInsets,
): number {
  return Math.max(0, Math.min(want, contentHeightPx + insets.bottom - fragmentBottom));
}

/**
 * 分页时浮动表格的状态：本页的绕排带（正文区坐标）、绕排的表、等着往下挪的首片。
 * 绕排时一页分成表上、表下两块：表上那块排满时不换页而是换到表下（enterBelow），真换页时 endPage。
 */
export class DocxFloatFlow {
  private readonly spans: Map<string, { top: number; bottom: number }>;
  private readonly floated = new Set<string>();
  /** below = 表下那块从本页第几项起（null = 还在表上）。 */
  private band: { top: number; bottom: number; full: number; below: number | null } | null = null;
  private shift: { tableId: string; page: number; want: number } | null = null;

  constructor(
    units: readonly MeasuredUnit[],
    private readonly insetsOf: ((pageIndex: number) => DocxPageInsets) | null,
  ) {
    this.spans = tableSpans(units);
  }

  /** 表上那块还没排满（这时换页只换到表下，断开不计孤行控制）。 */
  get above(): boolean {
    return this.band !== null && this.band.below === null;
  }

  /** 表下那块已开始、还没有内容（itemCount = 本页已有几项）。 */
  belowEmpty(itemCount: number): boolean {
    return this.band?.below === itemCount;
  }

  /** 表下那块已开始（同一页上不再重复标题行）。 */
  get below(): boolean {
    return this.band !== null && this.band.below !== null;
  }

  isFloated(tableId: string): boolean {
    return this.floated.has(tableId);
  }

  /** 换到表下：返回表下那块的高。 */
  enterBelow(itemCount: number): number {
    const band = this.band!;
    band.below = itemCount;
    return band.full - band.bottom;
  }

  /** 真换页：返回表下那块的第一项下标与它的起点，清掉本页状态。 */
  endPage(): { index: number; top: number } | null {
    const band = this.band;
    this.band = null;
    this.shift = null;
    return band && band.below !== null ? { index: band.below, top: band.bottom } : null;
  }

  /** 表格首行处怎么排；不是按页面定位的浮动表格（或本页已有绕排）时 null。cursor：表顶的正文区 y。 */
  plan(
    table: { id: string; floating?: DocxTableFloat | null },
    cursor: number,
    contentHeightPx: number,
    pageIndex: number,
    fresh: boolean,
  ): DocxFloatPlan | null {
    const span = this.spans.get(table.id);
    if (!table.floating || !span || !this.insetsOf || this.band) return null;
    const height = span.bottom - span.top;
    const insets = this.insetsOf(pageIndex);
    return planFloat(table.floating, height, cursor, contentHeightPx, insets, fresh);
  }

  /** 绕排：记下绕排带，返回表上那块的高与表在测量流里的高（后文从表格原来的起点接着排）。 */
  startWrap(
    tableId: string,
    plan: Extract<DocxFloatPlan, { kind: "wrap" }>,
    contentHeightPx: number,
  ): { above: number; height: number } {
    const span = this.spans.get(tableId)!;
    this.floated.add(tableId);
    this.band = { top: plan.bandTop, bottom: plan.bandBottom, full: contentHeightPx, below: null };
    return { above: Math.max(0, plan.bandTop), height: span.bottom - span.top };
  }

  noteShift(tableId: string, page: number, want: number): void {
    this.shift = { tableId, page, want };
  }

  /** 表格在本页断开（片底 fragmentBottom，正文区坐标）：本页这一片往下挪多少；不用挪时 0。 */
  takeShift(
    tableId: string,
    page: number,
    fragmentBottom: number,
    contentHeightPx: number,
  ): number {
    const shift = this.shift;
    if (shift?.tableId !== tableId) return 0;
    this.shift = null;
    if (shift.page !== page || !this.insetsOf) return 0;
    return floatShiftPx(shift.want, fragmentBottom, contentHeightPx, this.insetsOf(page));
  }
}

/** 纸面上正文区的位置（px，未缩放）：浮动表格按它定横向位置。 */
export interface DocxPageBox {
  paddingTop: number;
  paddingLeft: number;
  contentWidth: number;
  pageWidth: number;
}

/**
 * 绕排的浮动表格在纸面上的框（页面盒坐标）与表格的横向对齐：
 * 横向按 horzAnchor 取框（page = 整张纸，其余 = 版心），tblpXSpec 写了时表格在框里左 / 中 / 右对齐，
 * 否则表格左边在框左 + tblpX 处。
 */
export function floatBox(
  float: DocxTableFloat,
  topPx: number,
  box: DocxPageBox,
): { top: number; left: number; width: number; align: "left" | "center" | "right" } {
  const page = float.hAnchor === "page";
  const left = page ? 0 : box.paddingLeft;
  const width = page ? box.pageWidth : box.contentWidth;
  const top = box.paddingTop + topPx;
  const spec = float.xAlign;
  if (spec === "center" || spec === "right") return { top, left, width, align: spec };
  if (spec === "left" || spec === "inside") return { top, left, width, align: "left" };
  if (spec === "outside") return { top, left, width, align: "right" };
  return { top, left: left + px(float.xTwips), width, align: "left" };
}

/** 各表格在测量流里的上下沿（首行顶、末行底）。 */
export function tableSpans(
  units: readonly MeasuredUnit[],
): Map<string, { top: number; bottom: number }> {
  const spans = new Map<string, { top: number; bottom: number }>();
  for (const unit of units) {
    if (unit.kind !== "t") continue;
    const span = spans.get(unit.blockId);
    if (span) span.bottom = Math.max(span.bottom, unit.bottom);
    else spans.set(unit.blockId, { top: unit.top, bottom: unit.bottom });
  }
  return spans;
}
