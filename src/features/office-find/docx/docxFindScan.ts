/**
 * Word 查找的命中清单：按画出来的页面 DOM 数（页码域、页眉页脚变体都按本页实际显示的算），
 * 只读，不改 DOM。
 *
 * - 范围：各 `[data-docx-page]` 里的段落（正文、表格、文本框、图文框、浮动表格、页眉页脚），
 *   以及纸外批注栏里的批注卡正文和被删文字气泡。测量流在页面之外，天然不算。
 * - 不算：跨页重复的标题行、注音字、段落标记修订符号、读屏隐藏的内容（折起来的批注等）。
 * - 跨页拆开的段落 / 表格行两页各渲染一份完整 DOM（外包 data-docx-clip 裁剪窗口），
 *   命中只在露出一半以上的那一页算。
 * - 同一页内顺序：页眉 → 正文 → 页脚 → 本页批注栏 → 本页没显示出来的批注（按模型数，跳到时弹卡）。
 * - 命中不跨段落。
 */
import type { DocxComment } from "../../../generated/commands";
import type { DocxCommentThread } from "../../office-docx/ui/review/docxReviewModel";
import { OFFICE_FIND_SCAN_LIMIT } from "../constants";
import { findRangesInElement } from "../officeFindDom";
import { findMatchOffsets, type OfficeFindOptions } from "../officeFindMatch";

export const DOCX_FIND_AREA = {
  HEADER: "header",
  BODY: "body",
  FOOTER: "footer",
  COMMENT: "comment",
  REVISION: "revision",
} as const;
export type DocxFindArea = (typeof DOCX_FIND_AREA)[keyof typeof DOCX_FIND_AREA];

const PAGE_SELECTOR = "[data-docx-page]";
const PARAGRAPH_SELECTOR = "[data-docx-block-id], [data-docx-para-id]";
const HF_PART_ATTR = "data-docx-hf-part";
/** 页面里不按段落扫的子树：重复标题行、批注栏（单独扫）、修订竖线层。 */
const NOT_BODY_SELECTOR = "[data-docx-repeat], [data-docx-markup-rail], [data-docx-change-bars]";
const CLIP_SELECTOR = "[data-docx-clip]";
const COMMENT_CARD_ATTR = "data-docx-comment-thread";
/** 被删文字的气泡（格式修订气泡写的是属性名，不算）。 */
const DELETED_BALLOON_SELECTOR = "[data-docx-revision-balloon][data-docx-revision] p";
const HIDDEN_SELECTOR = '[aria-hidden="true"]';
/** 裁剪窗口切在行与行之间：露出不到一半的行算在另一页。 */
const CLIP_VISIBLE_RATIO = 0.5;

interface DocxFindMatchBase {
  pageIndex: number;
  area: DocxFindArea;
  /** 在滚动内容里的纵坐标（px，相对内容顶部），滚动条刻度和定位用；量不到为 0。 */
  y: number;
}

/** 画在页面上的命中：直接给 Range。 */
export interface DocxDomMatch extends DocxFindMatchBase {
  kind: "dom";
  range: Range;
  /** 批注卡里的命中：所属批注串。 */
  threadId?: string;
}

/** 没显示出来的批注里的命中：跳到时弹出这一张批注卡。 */
export interface DocxHiddenCommentMatch extends DocxFindMatchBase {
  kind: "hidden-comment";
  threadId: string;
  /** 弹出卡里按批注 id 找段落，再按序号取命中。 */
  paragraphKey: string;
  ordinalInParagraph: number;
}

export type DocxFindMatch = DocxDomMatch | DocxHiddenCommentMatch;

export interface DocxFindScan {
  matches: DocxFindMatch[];
  truncated: boolean;
  /** 滚动内容总高（px），刻度按它换算。 */
  contentHeight: number;
}

export const EMPTY_DOCX_FIND_SCAN: DocxFindScan = {
  matches: [],
  truncated: false,
  contentHeight: 0,
};

export function commentText(comment: DocxComment): string {
  return comment.text ?? (comment.paragraphs ?? []).join("\n");
}

function skipNonText(element: Element): boolean {
  return (
    element.matches(PARAGRAPH_SELECTOR) ||
    element.hasAttribute("data-docx-ruby-text") ||
    element.hasAttribute("data-docx-review-mark") ||
    element.getAttribute("aria-hidden") === "true"
  );
}

function rectOf(range: Range): DOMRect | null {
  return typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
}

/** 命中在裁剪窗口里露出一半以上（没有布局的环境一律算露出）。 */
function visibleInClip(range: Range, clip: Element | null): boolean {
  if (!clip) return true;
  const rect = rectOf(range);
  if (!rect || rect.height === 0) return true;
  const box = clip.getBoundingClientRect();
  const shown = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
  return shown >= rect.height * CLIP_VISIBLE_RATIO;
}

function isHiddenWithin(element: Element, stop: Element): boolean {
  const hidden = element.closest(HIDDEN_SELECTOR);
  return hidden !== null && stop.contains(hidden);
}

function areaOf(paragraph: Element): DocxFindArea {
  const part = paragraph.closest(`[${HF_PART_ATTR}]`)?.getAttribute(HF_PART_ATTR);
  if (part === DOCX_FIND_AREA.HEADER) return DOCX_FIND_AREA.HEADER;
  if (part === DOCX_FIND_AREA.FOOTER) return DOCX_FIND_AREA.FOOTER;
  return DOCX_FIND_AREA.BODY;
}

interface ScanContext {
  query: string;
  options: OfficeFindOptions;
  limit: number;
  matches: DocxFindMatch[];
  /** 内容坐标换算：client Y → 内容 Y。 */
  toContentY: (clientY: number) => number;
}

function full(ctx: ScanContext): boolean {
  return ctx.matches.length >= ctx.limit;
}

function pushRanges(
  ctx: ScanContext,
  ranges: Range[],
  base: { pageIndex: number; area: DocxFindArea; threadId?: string },
) {
  for (const range of ranges) {
    if (full(ctx)) return;
    const rect = rectOf(range);
    ctx.matches.push({ kind: "dom", ...base, range, y: rect ? ctx.toContentY(rect.top) : 0 });
  }
}

/** 一页的页眉、正文、页脚段落（按区域分桶后依序输出）。 */
function scanPageParagraphs(ctx: ScanContext, page: Element, pageIndex: number) {
  const buckets: Record<"header" | "body" | "footer", Array<[Element, DocxFindArea]>> = {
    header: [],
    body: [],
    footer: [],
  };
  for (const paragraph of Array.from(page.querySelectorAll(PARAGRAPH_SELECTOR))) {
    const excluded = paragraph.closest(NOT_BODY_SELECTOR);
    if (excluded && page.contains(excluded)) continue;
    if (isHiddenWithin(paragraph, page)) continue;
    const area = areaOf(paragraph);
    buckets[area as keyof typeof buckets].push([paragraph, area]);
  }
  for (const [paragraph, area] of [...buckets.header, ...buckets.body, ...buckets.footer]) {
    if (full(ctx)) return;
    const clip = paragraph.closest(CLIP_SELECTOR);
    const ranges = findRangesInElement(paragraph, ctx.query, ctx.options, skipNonText).filter(
      (range) => visibleInClip(range, clip && page.contains(clip) ? clip : null),
    );
    pushRanges(ctx, ranges, { pageIndex, area });
  }
}

function visibleCardBodies(card: Element): Element[] {
  return Array.from(card.querySelectorAll("p")).filter((p) => !isHiddenWithin(p, card));
}

/** 正文露在批注栏里的批注串（卡片折起来的不算）。 */
function shownThreadIds(pages: Element[]): Set<string> {
  const shown = new Set<string>();
  for (const page of pages) {
    for (const card of Array.from(page.querySelectorAll(`[${COMMENT_CARD_ATTR}]`))) {
      const id = card.getAttribute(COMMENT_CARD_ATTR);
      if (id && visibleCardBodies(card).length > 0) shown.add(id);
    }
  }
  return shown;
}

/** 本页批注栏：批注卡正文（折起来的算到「没显示出来的批注」里）和被删文字气泡。 */
function scanPageRail(ctx: ScanContext, page: Element, pageIndex: number) {
  for (const card of Array.from(page.querySelectorAll(`[${COMMENT_CARD_ATTR}]`))) {
    const threadId = card.getAttribute(COMMENT_CARD_ATTR) ?? "";
    for (const body of visibleCardBodies(card)) {
      if (full(ctx)) return;
      const ranges = findRangesInElement(body, ctx.query, ctx.options);
      pushRanges(ctx, ranges, { pageIndex, area: DOCX_FIND_AREA.COMMENT, threadId });
    }
  }
  for (const body of Array.from(page.querySelectorAll(DELETED_BALLOON_SELECTOR))) {
    if (full(ctx)) return;
    const ranges = findRangesInElement(body, ctx.query, ctx.options);
    pushRanges(ctx, ranges, { pageIndex, area: DOCX_FIND_AREA.REVISION });
  }
}

/** 属性选择器里的值转义（jsdom 等没有 CSS.escape 的环境退回手工转义引号和反斜杠）。 */
export function cssId(id: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, "\\$&");
}

/** 批注锚点所在的页（找不到锚点就放第一页，和没有正文锚点的批注一样）。 */
function anchorPageOf(
  thread: DocxCommentThread,
  pages: Element[],
): { pageIndex: number; anchor: Element | null } {
  const point = thread.root.anchor?.start;
  if (point) {
    const id = cssId(point.paragraphId || point.blockId);
    const selector = `[data-docx-para-id="${id}"], [data-docx-block-id="${id}"]`;
    for (let i = 0; i < pages.length; i += 1) {
      const anchor = pages[i].querySelector(selector);
      if (anchor) return { pageIndex: i, anchor };
    }
  }
  return { pageIndex: 0, anchor: null };
}

interface HiddenThread {
  thread: DocxCommentThread;
  y: number;
}

function pushHiddenComments(ctx: ScanContext, pageIndex: number, hidden: HiddenThread[]) {
  for (const { thread, y } of hidden) {
    for (const comment of [thread.root, ...thread.replies]) {
      if (full(ctx)) return;
      const room = ctx.limit - ctx.matches.length;
      const offsets = findMatchOffsets(commentText(comment), ctx.query, ctx.options, room);
      offsets.forEach((_, ordinalInParagraph) => {
        ctx.matches.push({
          kind: "hidden-comment",
          pageIndex,
          area: DOCX_FIND_AREA.COMMENT,
          y,
          threadId: thread.id,
          paragraphKey: comment.id,
          ordinalInParagraph,
        });
      });
    }
  }
}

export function scanDocxFind(
  scroller: HTMLElement,
  threads: readonly DocxCommentThread[],
  query: string,
  options: OfficeFindOptions,
  limit = OFFICE_FIND_SCAN_LIMIT,
): DocxFindScan {
  const box = scroller.getBoundingClientRect();
  const toContentY = (clientY: number) => clientY - box.top + scroller.scrollTop;
  const ctx: ScanContext = { query, options, limit, matches: [], toContentY };
  const pages = Array.from(scroller.querySelectorAll(PAGE_SELECTOR));

  // 没显示出来的批注串按锚点所在页分组，排在该页批注栏之后。
  const shown = shownThreadIds(pages);
  const hiddenByPage = new Map<number, HiddenThread[]>();
  for (const thread of threads) {
    if (shown.has(thread.id)) continue;
    const { pageIndex, anchor } = anchorPageOf(thread, pages);
    const y = anchor ? toContentY(anchor.getBoundingClientRect().top) : 0;
    hiddenByPage.set(pageIndex, [...(hiddenByPage.get(pageIndex) ?? []), { thread, y }]);
  }

  const pageCount = Math.max(pages.length, hiddenByPage.size > 0 ? 1 : 0);
  for (let pageIndex = 0; pageIndex < pageCount && !full(ctx); pageIndex += 1) {
    const page = pages[pageIndex];
    if (page) {
      scanPageParagraphs(ctx, page, pageIndex);
      scanPageRail(ctx, page, pageIndex);
    }
    pushHiddenComments(ctx, pageIndex, hiddenByPage.get(pageIndex) ?? []);
  }
  return {
    matches: ctx.matches,
    truncated: full(ctx),
    contentHeight: scroller.scrollHeight,
  };
}

/** 视口顶端之后（含）的第一个命中；都在上面就从头算第一个。 */
export function firstMatchInView(scan: DocxFindScan, scrollTop: number): number {
  if (scan.matches.length === 0) return -1;
  const index = scan.matches.findIndex((match) => match.y >= scrollTop);
  return index < 0 ? 0 : index;
}
