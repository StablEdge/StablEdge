import { describe, expect, it } from "vitest";

import {
  changedLineSpans,
  layoutBubbles,
  mergeChangeBars,
  type BubbleLayoutItem,
} from "../../ui/review/docxMarkupLayout";

const GAP = 8;

function bottoms(items: BubbleLayoutItem[], tops: Map<string, number>) {
  return items
    .map((item) => ({ top: tops.get(item.id)!, bottom: tops.get(item.id)! + item.height }))
    .sort((a, b) => a.top - b.top);
}

function expectNoOverlap(items: BubbleLayoutItem[], tops: Map<string, number>) {
  const placed = bottoms(items, tops);
  for (let i = 1; i < placed.length; i += 1) {
    expect(placed[i]!.top).toBeGreaterThanOrEqual(placed[i - 1]!.bottom + GAP - 1e-6);
  }
}

describe("layoutBubbles", () => {
  it("aligns bubbles with their anchors when there is room", () => {
    const items = [
      { id: "a", anchorTop: 100, height: 40 },
      { id: "b", anchorTop: 300, height: 40 },
    ];
    const tops = layoutBubbles(items, { gap: GAP });
    expect(tops.get("a")).toBe(100);
    expect(tops.get("b")).toBe(300);
  });

  it("pushes crowded bubbles down without overlap, ordered by anchor", () => {
    const items = [
      { id: "b", anchorTop: 110, height: 50 },
      { id: "a", anchorTop: 100, height: 50 },
      { id: "c", anchorTop: 120, height: 50 },
    ];
    const tops = layoutBubbles(items, { gap: GAP });
    expect(tops.get("a")).toBe(100);
    expect(tops.get("b")).toBe(158);
    expect(tops.get("c")).toBe(216);
    expectNoOverlap(items, tops);
  });

  it("keeps anchors in input order when they share the same Y", () => {
    const items = [
      { id: "x", anchorTop: 50, height: 20 },
      { id: "y", anchorTop: 50, height: 20 },
    ];
    const tops = layoutBubbles(items, { gap: GAP });
    expect(tops.get("x")).toBeLessThan(tops.get("y")!);
  });

  it("pins the active bubble at its anchor and moves earlier bubbles up", () => {
    const items = [
      { id: "a", anchorTop: 100, height: 50 },
      { id: "b", anchorTop: 110, height: 50 },
      { id: "c", anchorTop: 120, height: 50 },
    ];
    const tops = layoutBubbles(items, { gap: GAP, activeId: "b" });
    expect(tops.get("b")).toBe(110);
    expect(tops.get("a")).toBe(110 - GAP - 50);
    expect(tops.get("c")).toBe(110 + 50 + GAP);
    expectNoOverlap(items, tops);
  });

  it("falls back to stacking from the top when there is no room above the active bubble", () => {
    const items = [
      { id: "a", anchorTop: 10, height: 60 },
      { id: "b", anchorTop: 20, height: 60 },
    ];
    const tops = layoutBubbles(items, { gap: GAP, activeId: "b", minTop: 0 });
    expect(tops.get("a")).toBe(10);
    expect(tops.get("b")).toBe(10 + 60 + GAP);
    expectNoOverlap(items, tops);
  });

  it("pulls bubbles back above the page bottom, last one first", () => {
    const items = [
      { id: "a", anchorTop: 100, height: 50 },
      { id: "b", anchorTop: 700, height: 50 },
      { id: "c", anchorTop: 760, height: 50 },
    ];
    const tops = layoutBubbles(items, { gap: GAP, maxBottom: 800 });
    // c 贴住页底，b 给它让位，a 离得远不动。
    expect(tops.get("c")).toBe(750);
    expect(tops.get("b")).toBe(750 - GAP - 50);
    expect(tops.get("a")).toBe(100);
    expectNoOverlap(items, tops);
  });

  it("keeps the active bubble inside the page too", () => {
    const items = [
      { id: "a", anchorTop: 700, height: 50 },
      { id: "b", anchorTop: 790, height: 50 },
    ];
    const tops = layoutBubbles(items, { gap: GAP, maxBottom: 800, activeId: "b" });
    expect(tops.get("b")).toBe(750);
    expect(tops.get("a")).toBe(750 - GAP - 50);
  });

  it("stacks from the top when the column is taller than the page", () => {
    const items = [
      { id: "a", anchorTop: 50, height: 60 },
      { id: "b", anchorTop: 60, height: 60 },
      { id: "c", anchorTop: 70, height: 60 },
    ];
    const tops = layoutBubbles(items, { gap: GAP, minTop: 0, maxBottom: 150 });
    expect(tops.get("a")).toBe(0);
    expect(tops.get("b")).toBe(60 + GAP);
    expect(tops.get("c")).toBe((60 + GAP) * 2);
  });

  it("clamps anchors above minTop and ignores unknown active ids", () => {
    const tops = layoutBubbles([{ id: "a", anchorTop: -20, height: 10 }], {
      gap: GAP,
      minTop: 4,
      activeId: "missing",
    });
    expect(tops.get("a")).toBe(4);
  });
});

describe("changedLineSpans", () => {
  // 三行字形：行高 20、字形高 12，段落盒 100–160。
  const lines = [
    { top: 104, bottom: 116 },
    { top: 124, bottom: 136 },
    { top: 144, bottom: 156 },
  ];
  const box = { top: 100, bottom: 160 };

  it("marks only the lines that hold a revision mark", () => {
    expect(changedLineSpans(lines, [{ top: 126, bottom: 134 }], box)).toEqual([
      { top: 120, bottom: 140 },
    ]);
  });

  it("extends the first and last line to the paragraph box", () => {
    const marks = [
      { top: 104, bottom: 116 },
      { top: 146, bottom: 154 },
    ];
    expect(changedLineSpans(lines, marks, box)).toEqual([
      { top: 100, bottom: 120 },
      { top: 140, bottom: 160 },
    ]);
  });

  it("returns touching spans for a mark that wraps across lines", () => {
    const marks = [
      { top: 104, bottom: 116 },
      { top: 124, bottom: 136 },
    ];
    const spans = changedLineSpans(lines, marks, box);
    expect(spans).toEqual([
      { top: 100, bottom: 120 },
      { top: 120, bottom: 140 },
    ]);
    const bars = spans.map((span) => ({ top: span.top, height: span.bottom - span.top }));
    expect(mergeChangeBars(bars)).toEqual([{ top: 100, height: 40 }]);
  });

  it("ignores marks outside the paragraph and paragraphs without lines", () => {
    expect(changedLineSpans(lines, [{ top: 300, bottom: 312 }], box)).toEqual([]);
    expect(changedLineSpans([], [{ top: 104, bottom: 116 }], box)).toEqual([]);
  });
});

describe("mergeChangeBars", () => {
  it("merges overlapping and touching bars and drops empty ones", () => {
    expect(
      mergeChangeBars([
        { top: 50, height: 10 },
        { top: 0, height: 20 },
        { top: 20, height: 5 },
        { top: 55, height: 20 },
        { top: 90, height: 0 },
      ]),
    ).toEqual([
      { top: 0, height: 25 },
      { top: 50, height: 25 },
    ]);
  });
});
