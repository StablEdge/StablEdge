// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { markGridArea } from "./xlsxAnnotationMarks";
import { XlsxAnnotationHighlights } from "./XlsxAnnotationHighlights";

/** 不筛选：行 r 落在 grid 第 r+2 行（第 1 行是表头）。 */
const allRows = Array.from({ length: 20 }, (_, i) => i);
const gridRows = (rows: number[]) => new Map(rows.map((row, order) => [row, order + 2]));

describe("markGridArea", () => {
  it("不筛选时按行列号直接换算（含表头那一行一列）", () => {
    const area = markGridArea(
      { minRow: 1, maxRow: 3, minCol: 0, maxCol: 2 },
      allRows,
      gridRows(allRows),
      10,
    );
    expect(area).toEqual({ gridRow: "3 / 6", gridColumn: "2 / 5" });
  });

  it("筛选后按紧凑排列的可见行定跨度", () => {
    const visible = [0, 2, 5, 6, 9];
    const area = markGridArea(
      { minRow: 1, maxRow: 7, minCol: 1, maxCol: 1 },
      visible,
      gridRows(visible),
      10,
    );
    // 可见的 2、5、6 → grid 第 3～5 行。
    expect(area).toEqual({ gridRow: "3 / 6", gridColumn: "3 / 4" });
  });

  it("选区整块被筛掉或在铺开范围外时不画", () => {
    const visible = [0, 5];
    expect(
      markGridArea({ minRow: 1, maxRow: 3, minCol: 0, maxCol: 0 }, visible, gridRows(visible), 10),
    ).toBeNull();
    expect(
      markGridArea(
        { minRow: 0, maxRow: 0, minCol: 12, maxCol: 14 },
        allRows,
        gridRows(allRows),
        10,
      ),
    ).toBeNull();
  });

  it("右边超出铺开列数时截到最后一列", () => {
    const area = markGridArea(
      { minRow: 0, maxRow: 0, minCol: 8, maxCol: 30 },
      allRows,
      gridRows(allRows),
      10,
    );
    expect(area?.gridColumn).toBe("10 / 12");
  });
});

describe("XlsxAnnotationHighlights", () => {
  it("只画当前工作表的标注，且不挡指针", () => {
    const { container } = render(
      <XlsxAnnotationHighlights
        marks={[
          {
            id: "a",
            sheetId: "1",
            color: "yellow",
            range: { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 },
          },
          {
            id: "b",
            sheetId: "2",
            color: "red",
            range: { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 },
          },
        ]}
        sheetId="1"
        rowIndexes={allRows}
        gridRowByIndex={gridRows(allRows)}
        totalCols={10}
      />,
    );
    const items = container.querySelectorAll("[data-xlsx-annotation]");
    expect(items).toHaveLength(1);
    expect(items[0]?.getAttribute("data-xlsx-annotation")).toBe("a");
    expect(items[0]?.className).toContain("pointer-events-none");
  });
});
