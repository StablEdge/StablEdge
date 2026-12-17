import { afterEach, describe, expect, it } from "vitest";

import { DOCX_CHANGED_LINES } from "../../constants";
import { measurePageMarkup } from "../../ui/review/docxMarkupMeasure";
import type { DocxAnchorRun } from "../../ui/review/docxCommentAnchors";
import type { DocxCommentThread } from "../../ui/review/docxReviewModel";
import { comment } from "../__fixtures__/docxReviewFixtures";

/** jsdom 不做布局：给元素钉一个固定的 client 矩形（只用到纵向坐标）。 */
function setRect(el: HTMLElement, top: number, height: number): HTMLElement {
  const rect = { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top };
  el.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
  return el;
}

function el(
  attrs: Record<string, string>,
  top: number,
  height: number,
  ...children: HTMLElement[]
) {
  const node = document.createElement("div");
  Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, value));
  children.forEach((child) => node.appendChild(child));
  return setRect(node, top, height);
}

/** 行内片段的矩形（getClientRects）：每项 [top, height]。 */
function rectList(spans: [number, number][]): DOMRectList {
  return spans.map(([top, height]) => ({ top, bottom: top + height, height })) as never;
}

const rangeProto = Range.prototype as { getClientRects?: unknown };
const originalRangeRects = rangeProto.getClientRects;
afterEach(() => {
  rangeProto.getClientRects = originalRangeRects;
});

/** 按行标竖线的段落：lines 是段落各行的字形矩形，marks 是修订文字（ins）各行内片段的矩形。 */
function linedParagraph(
  top: number,
  height: number,
  lines: [number, number][],
  marks: [number, number][],
) {
  const mark = document.createElement("ins");
  mark.getClientRects = () => rectList(marks);
  const paragraph = el({ "data-docx-changed": DOCX_CHANGED_LINES }, top, height, mark);
  // jsdom 的 Range 没有 getClientRects：按选中的段落给行矩形。
  rangeProto.getClientRects = () => rectList(lines);
  return paragraph;
}

function page(top: number, ...children: HTMLElement[]) {
  const node = el({}, top, 1000, ...children);
  document.body.appendChild(node);
  return node;
}

const P1_R1: DocxAnchorRun = { paragraphId: "p1", runId: "r1" };
const CHANGED_P1 = { "data-docx-changed": "", "data-docx-block-id": "p1" };

function thread(id: string, anchored = true): DocxCommentThread {
  const root = anchored ? comment(id) : comment(id, { anchor: undefined });
  return { id, root, replies: [], resolved: false };
}

function measure(
  pageEl: HTMLElement,
  options: {
    zoom?: number;
    threads?: DocxCommentThread[];
    runs?: [string, DocxAnchorRun][];
    orphans?: boolean;
  } = {},
) {
  return measurePageMarkup({
    page: pageEl,
    zoom: options.zoom ?? 1,
    threads: options.threads ?? [],
    anchorRunByThread: new Map(options.runs ?? []),
    includeOrphans: options.orphans ?? false,
  });
}

describe("measurePageMarkup", () => {
  it("converts client coordinates to unscaled page coordinates", () => {
    const pageEl = page(100, el(CHANGED_P1, 300, 40, el({ "data-docx-run-id": "r1" }, 310, 20)));

    const result = measure(pageEl, { zoom: 2, threads: [thread("k1")], runs: [["k1", P1_R1]] });

    expect(result.anchors).toEqual([{ id: "k1", anchorTop: 105 }]);
    expect(result.bars).toEqual([{ top: 100, height: 20 }]);
  });

  it("counts split paragraphs only on the page where the element starts", () => {
    const clipped = () => el(CHANGED_P1, 0, 300, el({ "data-docx-run-id": "r1" }, 10, 20));
    // 第 1 页：裁剪窗口从段落顶开始，显示前 200px。
    const first = clipped();
    setRect(first, 800, 300);
    setRect(first.firstElementChild as HTMLElement, 810, 20);
    const firstPage = page(700, el({ "data-docx-clip": "" }, 800, 200, first));
    // 第 2 页：同一段落整份 DOM 上移 200px，裁剪窗口只露出后 100px。
    const second = clipped();
    setRect(second, -100, 300);
    setRect(second.firstElementChild as HTMLElement, -90, 20);
    const secondPage = page(100, el({ "data-docx-clip": "" }, 100, 100, second));
    const options = { threads: [thread("k1")], runs: [["k1", P1_R1]] as [string, DocxAnchorRun][] };

    const onFirst = measure(firstPage, options);
    const onSecond = measure(secondPage, options);

    expect(onFirst.anchors).toEqual([{ id: "k1", anchorTop: 110 }]);
    expect(onFirst.bars).toEqual([{ top: 100, height: 200 }]);
    expect(onSecond.anchors).toEqual([]);
    expect(onSecond.bars).toEqual([{ top: 0, height: 100 }]);
  });

  it("tells apart runs that share an id in different paragraphs", () => {
    // run id 只在段内唯一：两段都有 r1，批注锚在第二段（正文段）和单元格段的 r1 上。
    const run = (top: number) => el({ "data-docx-run-id": "r1" }, top, 20);
    const pageEl = page(
      0,
      el({ "data-docx-block-id": "p1" }, 100, 30, run(100)),
      el({ "data-docx-block-id": "p2" }, 400, 30, run(405)),
      el({ "data-docx-para-id": "c0-p" }, 600, 30, run(610)),
    );
    const otherPage = page(0, el({ "data-docx-block-id": "p1" }, 100, 30, run(100)));
    const options = {
      threads: [thread("k1"), thread("k2")],
      runs: [
        ["k1", { paragraphId: "p2", runId: "r1" }],
        ["k2", { paragraphId: "c0-p", runId: "r1" }],
      ] as [string, DocxAnchorRun][],
    };

    expect(measure(pageEl, options).anchors).toEqual([
      { id: "k1", anchorTop: 405 },
      { id: "k2", anchorTop: 610 },
    ]);
    // 别的页上只有同号 run、没有锚点段落：不出气泡。
    expect(measure(otherPage, options).anchors).toEqual([]);
  });

  it("drops change bars for elements hidden entirely by the clip window", () => {
    const hidden = el({ "data-docx-changed": "" }, 0, 50);
    const pageEl = page(0, el({ "data-docx-clip": "" }, 100, 100, hidden));

    expect(measure(pageEl).bars).toEqual([]);
  });

  it("merges overlapping change bars from nested rows and paragraphs", () => {
    const pageEl = page(
      0,
      el({ "data-docx-changed": "" }, 100, 50, el({ "data-docx-changed": "" }, 120, 60)),
      el({ "data-docx-changed": "" }, 400, 10),
    );

    expect(measure(pageEl).bars).toEqual([
      { top: 100, height: 80 },
      { top: 400, height: 10 },
    ]);
  });

  it("marks only the changed lines of a paragraph", () => {
    // 三行（行高 20、字形高 12），修订在第 2 行：竖线只标第 2 行，上下沿取行间隙的中点。
    const lines: [number, number][] = [
      [204, 12],
      [224, 12],
      [244, 12],
    ];
    const pageEl = page(100, linedParagraph(200, 60, lines, [[226, 8]]));

    expect(measure(pageEl).bars).toEqual([{ top: 120, height: 20 }]);
    expect(measure(pageEl, { zoom: 2 }).bars).toEqual([{ top: 60, height: 10 }]);
  });

  it("joins the bars of a revision that wraps across lines", () => {
    const lines: [number, number][] = [
      [204, 12],
      [224, 12],
      [244, 12],
    ];
    const marks: [number, number][] = [
      [224, 12],
      [244, 12],
    ];
    const pageEl = page(100, linedParagraph(200, 60, lines, marks));

    expect(measure(pageEl).bars).toEqual([{ top: 120, height: 40 }]);
  });

  it("keeps changed lines on the page that shows them when the paragraph is split", () => {
    // 段落 800–860 三行，裁剪窗口只露出前两行（800–840）；修订在第 1、3 行。
    const lines: [number, number][] = [
      [804, 12],
      [824, 12],
      [844, 12],
    ];
    const marks: [number, number][] = [
      [804, 12],
      [844, 12],
    ];
    const paragraph = linedParagraph(800, 60, lines, marks);
    const pageEl = page(700, el({ "data-docx-clip": "" }, 800, 40, paragraph));

    expect(measure(pageEl).bars).toEqual([{ top: 100, height: 20 }]);
  });

  it("marks the whole paragraph when lines cannot be measured", () => {
    // 没有布局（修订文字量不到矩形）：退回整段。
    const pageEl = page(0, linedParagraph(200, 60, [], []));

    expect(measure(pageEl).bars).toEqual([{ top: 200, height: 60 }]);
  });

  it("falls back to the anchor paragraph when the thread has no anchored run", () => {
    const pageEl = page(0, el({ "data-docx-block-id": "p1" }, 240, 30));

    expect(measure(pageEl, { threads: [thread("k1")] }).anchors).toEqual([
      { id: "k1", anchorTop: 240 },
    ]);
  });

  it("places threads without a body anchor at the top of the first page only", () => {
    const threads = [thread("k1", false), thread("k2")];
    const pageEl = page(0);

    expect(measure(pageEl, { threads, orphans: true }).anchors).toEqual([
      { id: "k1", anchorTop: 0 },
    ]);
    expect(measure(pageEl, { threads, orphans: false }).anchors).toEqual([]);
  });
});
