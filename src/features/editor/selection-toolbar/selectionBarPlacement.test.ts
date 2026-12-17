// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  clampSelectionBarCenter,
  placeSelectionBar,
  scrollContainerOf,
  SELECTION_BAR_EDGE_MARGIN,
  SELECTION_BAR_GAP,
  selectionBarBounds,
} from "./selectionBarPlacement";

const BOUNDS = { left: 100, right: 600 };
const WIDTH = 200;
const HALF = WIDTH / 2;

function boxAt(left: number, width: number): HTMLDivElement {
  const el = document.createElement("div");
  el.getBoundingClientRect = () => new DOMRect(left, 0, width, 300);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("clampSelectionBarCenter", () => {
  it("放得下时不动", () => {
    expect(clampSelectionBarCenter(350, WIDTH, BOUNDS)).toBe(350);
  });

  it("选区贴右边时整条推回容器里", () => {
    expect(clampSelectionBarCenter(590, WIDTH, BOUNDS)).toBe(
      BOUNDS.right - SELECTION_BAR_EDGE_MARGIN - HALF,
    );
  });

  it("选区贴左边时整条推回容器里", () => {
    expect(clampSelectionBarCenter(105, WIDTH, BOUNDS)).toBe(
      BOUNDS.left + SELECTION_BAR_EDGE_MARGIN + HALF,
    );
  });

  it("容器比浮条还窄时放在容器正中", () => {
    expect(clampSelectionBarCenter(590, 800, BOUNDS)).toBe((BOUNDS.left + BOUNDS.right) / 2);
  });

  it("宽度没量到时原样返回", () => {
    expect(clampSelectionBarCenter(5000, 0, BOUNDS)).toBe(5000);
  });
});

describe("selectionBarBounds", () => {
  it("取容器与窗口的交集", () => {
    expect(selectionBarBounds(boxAt(-50, 400))).toEqual({ left: 0, right: 350 });
    expect(selectionBarBounds(boxAt(100, 500))).toEqual({ left: 100, right: 600 });
  });

  it("没有容器或交集为空时用整个窗口", () => {
    const viewport = { left: 0, right: window.innerWidth };
    expect(selectionBarBounds(null)).toEqual(viewport);
    expect(selectionBarBounds(boxAt(window.innerWidth + 10, 100))).toEqual(viewport);
  });
});

describe("scrollContainerOf", () => {
  it("找最近的会滚动的祖先，都不滚动时为 null", () => {
    const outer = document.createElement("div");
    outer.style.overflowY = "auto";
    const inner = document.createElement("p");
    outer.appendChild(inner);
    document.body.appendChild(outer);
    expect(scrollContainerOf(inner)).toBe(outer);

    const loose = document.createElement("p");
    document.body.appendChild(loose);
    expect(scrollContainerOf(loose)).toBeNull();
    expect(scrollContainerOf(null)).toBeNull();
  });
});

describe("placeSelectionBar", () => {
  const rect = { top: 10, bottom: 26, left: 580, right: 600 };

  it("不给 fit 时水平居中对齐选区（旧行为）", () => {
    expect(placeSelectionBar(rect).left).toBe(590);
  });

  it("给了宽度和范围时夹边，上下翻转不受影响", () => {
    const place = placeSelectionBar(rect, { width: WIDTH, bounds: BOUNDS });
    expect(place.left).toBe(BOUNDS.right - SELECTION_BAR_EDGE_MARGIN - HALF);
    expect(place.top).toBe(placeSelectionBar(rect).top);
    expect(place.above).toBe(false);
  });

  it("下方放不下时按实际高度翻到上方", () => {
    const height = 40;
    const top = window.innerHeight - 60;
    const place = placeSelectionBar(
      { top, bottom: top + 20, left: 200, right: 280 },
      { width: WIDTH, bounds: BOUNDS, height },
    );
    expect(place.above).toBe(true);
    expect(place.top).toBe(top - SELECTION_BAR_GAP - height);
  });

  it("上下都放不下时夹进窗口，上下各留边距", () => {
    const height = 40;
    const maxTop = window.innerHeight - SELECTION_BAR_EDGE_MARGIN - height;
    const tall = { left: 200, right: 280 };
    const upper = placeSelectionBar(
      { ...tall, top: 30, bottom: window.innerHeight - 8 },
      { width: WIDTH, bounds: BOUNDS, height },
    );
    expect(upper.above).toBe(true);
    expect(upper.top).toBe(SELECTION_BAR_EDGE_MARGIN);
    const lower = placeSelectionBar(
      { ...tall, top: 5, bottom: window.innerHeight - 28 },
      { width: WIDTH, bounds: BOUNDS, height },
    );
    expect(lower.above).toBe(false);
    expect(lower.top).toBe(maxTop);
  });
});
