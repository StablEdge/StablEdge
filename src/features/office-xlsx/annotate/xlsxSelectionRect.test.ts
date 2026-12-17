// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { cellRef } from "../model/xlsxModel";
import { XLSX_CELL_REF_ATTR, xlsxSelectionRect } from "./xlsxSelectionRect";

const CELL_W = 80;
const CELL_H = 20;

/** 按行列铺一张网格，每格的屏幕矩形按格子大小算；skip 里的格子不渲染（模拟合并 / 筛选）。 */
function grid(rows: number, cols: number, skip: string[] = []): HTMLElement {
  const root = document.createElement("div");
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const ref = cellRef(row, col);
      if (skip.includes(ref)) continue;
      const el = document.createElement("div");
      el.setAttribute(XLSX_CELL_REF_ATTR, ref);
      const left = col * CELL_W;
      const top = row * CELL_H;
      // jsdom 不做布局，矩形按格子大小手算。
      const box = { left, top, right: left + CELL_W, bottom: top + CELL_H };
      el.getBoundingClientRect = () => ({
        ...box,
        x: left,
        y: top,
        width: CELL_W,
        height: CELL_H,
        toJSON: () => box,
      });
      root.appendChild(el);
    }
  }
  return root;
}

describe("xlsxSelectionRect", () => {
  it("四角都在时取四角外接框", () => {
    const rect = xlsxSelectionRect(grid(5, 5), { minRow: 1, maxRow: 2, minCol: 1, maxCol: 3 });
    expect(rect).toEqual({ left: 80, top: 20, right: 320, bottom: 60 });
  });

  it("角被合并区盖住时扫已渲染格子", () => {
    const rect = xlsxSelectionRect(grid(5, 5, ["D3"]), {
      minRow: 1,
      maxRow: 2,
      minCol: 1,
      maxCol: 3,
    });
    expect(rect).toEqual({ left: 80, top: 20, right: 320, bottom: 60 });
  });

  it("选区里一个格子都没渲染时返回 null", () => {
    expect(
      xlsxSelectionRect(grid(2, 2), { minRow: 5, maxRow: 6, minCol: 0, maxCol: 0 }),
    ).toBeNull();
  });
});
