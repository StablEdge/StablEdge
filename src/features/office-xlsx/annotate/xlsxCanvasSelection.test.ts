// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxGridApi, XlsxViewportHelpers } from "../ui/gridTypes";
import { canvasAnnotationDecoration } from "./xlsxAnnotationMarks";
import {
  canvasIsSingleCell,
  canvasSelectionLocator,
  canvasSelectionRect,
} from "./xlsxCanvasSelection";

const sheet = { sheetId: "s1", name: "Data" };

function selection(over: Partial<XlsxSelection>): XlsxSelection {
  return {
    ranges: [{ r0: 0, c0: 0, r1: 0, c1: 0 }],
    activeRange: 0,
    active: { row: 0, col: 0 },
    anchor: { row: 0, col: 0 },
    mode: "cells",
    object: null,
    ...over,
  };
}

describe("canvasSelectionLocator", () => {
  it("取活动块，行列转 1 基；按模式标 cell / range / row / column", () => {
    const multi = selection({
      ranges: [
        { r0: 0, c0: 0, r1: 0, c1: 0 },
        { r0: 2, c0: 1, r1: 4, c1: 3 },
      ],
      activeRange: 1,
    });
    expect(canvasSelectionLocator(multi, sheet)).toMatchObject({
      sheetName: "Data",
      mode: "range",
      startRow: 3,
      startCol: 2,
      endRow: 5,
      endCol: 4,
    });
    expect(canvasSelectionLocator(selection({}), sheet)?.mode).toBe("cell");
    expect(canvasSelectionLocator(selection({ mode: "rows" }), sheet)?.mode).toBe("row");
    expect(canvasSelectionLocator(selection({ mode: "cols" }), sheet)?.mode).toBe("column");
  });

  it("选中浮动对象时没有格子引用", () => {
    expect(canvasSelectionLocator(selection({ object: { objectId: "o1" } }), sheet)).toBeNull();
  });
});

describe("canvasIsSingleCell", () => {
  /** B2:C3 是一个合并格：里面哪个格子都给整块矩形。 */
  const api = {
    cellRect: ({ row, col }: { row: number; col: number }) =>
      row >= 1 && row <= 2 && col >= 1 && col <= 2
        ? { x: 10, y: 20, w: 20, h: 40, pane: "main" }
        : { x: col * 10, y: row * 20, w: 10, h: 20, pane: "main" },
  } as unknown as XlsxGridApi;

  it("单格、合并格算一个；两格以上、整行整列不算", () => {
    expect(canvasIsSingleCell(api, selection({}))).toBe(true);
    const merged = selection({
      ranges: [{ r0: 1, c0: 1, r1: 2, c1: 2 }],
      active: { row: 1, col: 1 },
    });
    expect(canvasIsSingleCell(api, merged)).toBe(true);
    const two = selection({ ranges: [{ r0: 0, c0: 0, r1: 0, c1: 1 }] });
    expect(canvasIsSingleCell(api, two)).toBe(false);
    const beyondMerge = selection({
      ranges: [{ r0: 1, c0: 1, r1: 3, c1: 2 }],
      active: { row: 1, col: 1 },
    });
    expect(canvasIsSingleCell(api, beyondMerge)).toBe(false);
    expect(canvasIsSingleCell(api, selection({ mode: "rows" }))).toBe(false);
  });
});

describe("canvasSelectionRect", () => {
  it("可见的角加上网格根元素的偏移；整块滚出去返回 null", () => {
    const root = document.createElement("div");
    root.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect;
    const visible = new Set(["2,1", "2,3"]);
    const api = {
      rootElement: () => root,
      cellRect: ({ row, col }: { row: number; col: number }) =>
        visible.has(`${row},${col}`)
          ? { x: col * 10, y: row * 20, w: 10, h: 20, pane: "main" }
          : null,
    } as unknown as XlsxGridApi;
    const sel = selection({ ranges: [{ r0: 2, c0: 1, r1: 9, c1: 3 }] });
    expect(canvasSelectionRect(api, sel)).toEqual({ left: 110, top: 90, right: 140, bottom: 110 });
    visible.clear();
    expect(canvasSelectionRect(api, sel)).toBeNull();
  });
});

describe("canvasAnnotationDecoration", () => {
  afterEach(() => vi.restoreAllMocks());

  it("只画当前表的标注；没有就不出装饰", () => {
    const mark = {
      id: "m1",
      sheetId: "s1",
      color: "green" as const,
      range: { minRow: 1, maxRow: 2, minCol: 0, maxCol: 1 },
    };
    expect(canvasAnnotationDecoration([mark], "s2")).toBeNull();
    const palette: Record<string, string> = {
      "--success-border": "#bbf7d0",
      "--success": "#22c55e",
    };
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      getPropertyValue: (name: string) => palette[name] ?? "",
    } as unknown as CSSStyleDeclaration);
    const decoration = canvasAnnotationDecoration([mark], "s1");
    const ctx = {
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const rangeRects = vi.fn(() => [{ x: 0, y: 20, w: 40, h: 40, pane: "main" as const }]);
    decoration?.draw(ctx, { rangeRects } as unknown as XlsxViewportHelpers);
    expect(rangeRects).toHaveBeenCalledWith({ r0: 1, r1: 2, c0: 0, c1: 1 });
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 20, 40, 40);
    // 底色和 md 高亮同色（工具栏统一的 *-border），边框用同色系实色
    expect(ctx.fillStyle).toBe("#bbf7d0");
    expect(ctx.strokeStyle).toBe("#22c55e");
    expect(ctx.strokeRect).toHaveBeenCalledWith(0.5, 20.5, 39, 39);
  });
});
