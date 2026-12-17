import { DOCX_CHANGED_LINES } from "../../constants";
import { lineBoxesFromRects } from "../docxLineBoxes";
import {
  changedLineSpans,
  mergeChangeBars,
  type ChangeBar,
  type LineSpan,
} from "./docxMarkupLayout";
import type { DocxAnchorRun } from "./docxCommentAnchors";
import type { DocxCommentThread } from "./docxReviewModel";

/**
 * 从一页的真实 DOM 量出页边标记区需要的坐标（页面未缩放 px，相对页面盒顶）：
 * 本页该出现的批注锚点 Y、修订气泡定位点（data-docx-balloon-anchor）的 Y、连线起点、
 * 带修订元素的竖线区间（段落只标有改动的行，表格行 / 段落属性修订标整块）。
 *
 * 跨页拆分的段落会在两页各渲染一份完整 DOM（外包 data-docx-clip 裁剪窗口），
 * 所以元素只在「顶边落在本页可见窗口内」的那一页算数，跨页的批注不会出两份气泡。
 */

export interface MeasuredAnchor {
  id: string;
  anchorTop: number;
}

/** 连线在正文里的起点：定位元素首行的左下角（页面未缩放 px，相对页面盒左上角）。 */
export interface ConnectorOrigin {
  left: number;
  bottom: number;
}

export interface PageMarkupMeasure {
  /** 批注串（id = 批注串 id）和修订气泡（id = 气泡 id）。 */
  anchors: MeasuredAnchor[];
  bars: ChangeBar[];
  /** 气泡 id → 连线起点；没有正文锚点的批注没有。 */
  origins: Map<string, ConnectorOrigin>;
}

interface MeasureInput {
  page: HTMLElement;
  zoom: number;
  threads: readonly DocxCommentThread[];
  anchorRunByThread: ReadonlyMap<string, DocxAnchorRun>;
  /** 没有正文锚点的批注（如在页眉页脚）放到这一页顶部。 */
  includeOrphans: boolean;
}

type Span = LineSpan;

/** 段落里画在行内的修订标记：插入 / 删除的文字、格式修订的 run、段末的段落标记修订。 */
const LINE_MARK_SELECTOR =
  "ins, del, [data-docx-deleted], [data-docx-format-change], [data-docx-review-mark]";
const BALLOON_ANCHOR_SELECTOR = "[data-docx-balloon-anchor]";
/** 裁剪窗口切在行与行之间，和行的上下沿差几个 px：露出不到一半的行算在另一页。 */
const LINE_VISIBLE_RATIO = 0.5;

function spansOf(rects: Iterable<DOMRect>): Span[] {
  return Array.from(rects, (rect) => ({ top: rect.top, bottom: rect.bottom }));
}

/**
 * 段落里有改动的行（client 坐标）。不是按行标的元素（整块都算改动）、量不到行或标记（没有布局的环境）时
 * 返回 null，由调用方标整块。
 */
function changedLinesOf(el: HTMLElement): Span[] | null {
  if (el.dataset.docxChanged !== DOCX_CHANGED_LINES) return null;
  const marks = Array.from(el.querySelectorAll<HTMLElement>(LINE_MARK_SELECTOR)).flatMap((mark) =>
    spansOf(mark.getClientRects()).filter((span) => span.bottom > span.top),
  );
  const range = document.createRange();
  if (marks.length === 0 || typeof range.getClientRects !== "function") return null;
  range.selectNodeContents(el);
  const lines = lineBoxesFromRects(spansOf(range.getClientRects()), null);
  const changed = changedLineSpans(lines, marks, el.getBoundingClientRect());
  return changed.length > 0 ? changed : null;
}

function groupBy(elements: Iterable<HTMLElement>, keyOf: (el: HTMLElement) => string | undefined) {
  const map = new Map<string, HTMLElement[]>();
  for (const el of elements) {
    const key = keyOf(el);
    if (!key) continue;
    const list = map.get(key);
    if (list) list.push(el);
    else map.set(key, [el]);
  }
  return map;
}

function runElsIn(paragraph: HTMLElement, runId: string): HTMLElement[] {
  return Array.from(paragraph.querySelectorAll<HTMLElement>("[data-docx-run-id]")).filter(
    (el) => el.dataset.docxRunId === runId,
  );
}

export function measurePageMarkup(input: MeasureInput): PageMarkupMeasure {
  const { page, zoom, threads, anchorRunByThread, includeOrphans } = input;
  const scale = zoom > 0 ? zoom : 1;
  const pageRect = page.getBoundingClientRect();
  const pageTop = pageRect.top;
  const toLocal = (y: number) => (y - pageTop) / scale;
  const origins = new Map<string, ConnectorOrigin>();
  const anchors: MeasuredAnchor[] = [];
  /** 记一个锚点：气泡对齐元素顶边，连线从它首行的左下角引出。 */
  const pushAnchor = (id: string, el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const first = (typeof el.getClientRects === "function" && el.getClientRects()[0]) || box;
    anchors.push({ id, anchorTop: toLocal(box.top) });
    origins.set(id, { left: (first.left - pageRect.left) / scale, bottom: toLocal(first.bottom) });
  };

  /** 元素在本页的可见区间（client 坐标）；被裁剪窗口完全挡住时为 null。 */
  const visibleSpan = (el: HTMLElement): Span | null => {
    const rect = el.getBoundingClientRect();
    const clip = el.closest<HTMLElement>("[data-docx-clip]");
    if (!clip || !page.contains(clip)) return { top: rect.top, bottom: rect.bottom };
    const clipRect = clip.getBoundingClientRect();
    const top = Math.max(rect.top, clipRect.top);
    const bottom = Math.min(rect.bottom, clipRect.bottom);
    return bottom > top || rect.height === 0 ? { top, bottom } : null;
  };
  const startsOnPage = (el: HTMLElement): boolean => {
    const span = visibleSpan(el);
    return span !== null && el.getBoundingClientRect().top >= span.top;
  };

  const paragraphEls = groupBy(
    page.querySelectorAll<HTMLElement>("[data-docx-para-id], [data-docx-block-id]"),
    (el) => el.dataset.docxParaId ?? el.dataset.docxBlockId,
  );

  for (const thread of threads) {
    const anchor = thread.root.anchor;
    if (!anchor) {
      if (includeOrphans) anchors.push({ id: thread.id, anchorTop: 0 });
      continue;
    }
    // run id 只在段内唯一：先找到锚点所在的段落，再在段落里找那个 run。
    const anchorRun = anchorRunByThread.get(thread.id);
    const candidates = anchorRun
      ? paragraphEls.get(anchorRun.paragraphId)?.flatMap((el) => runElsIn(el, anchorRun.runId))
      : (paragraphEls.get(anchor.start.paragraphId) ?? paragraphEls.get(anchor.start.blockId));
    const el = candidates?.find(startsOnPage);
    if (el) pushAnchor(thread.id, el);
  }

  // 修订气泡：每个气泡在正文里只有一个定位点（跨页段落两页各渲染一份，只认露在本页的那份）。
  const seenBalloons = new Set<string>();
  page.querySelectorAll<HTMLElement>(BALLOON_ANCHOR_SELECTOR).forEach((el) => {
    if (!startsOnPage(el)) return;
    for (const id of (el.dataset.docxBalloonAnchor ?? "").split(" ")) {
      if (!id || seenBalloons.has(id)) continue;
      seenBalloons.add(id);
      pushAnchor(id, el);
    }
  });

  const bars: ChangeBar[] = [];
  const pushBar = (span: Span) => {
    bars.push({ top: toLocal(span.top), height: (span.bottom - span.top) / scale });
  };
  page.querySelectorAll<HTMLElement>("[data-docx-changed]").forEach((el) => {
    const span = visibleSpan(el);
    if (!span) return;
    const lines = changedLinesOf(el);
    if (!lines) {
      pushBar(span);
      return;
    }
    for (const line of lines) {
      const top = Math.max(line.top, span.top);
      const bottom = Math.min(line.bottom, span.bottom);
      if (bottom - top >= (line.bottom - line.top) * LINE_VISIBLE_RATIO) pushBar({ top, bottom });
    }
  });
  return { anchors, bars: mergeChangeBars(bars), origins };
}
