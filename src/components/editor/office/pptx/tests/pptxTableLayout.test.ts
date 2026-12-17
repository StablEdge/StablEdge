import { describe, expect, it } from "vitest";
import { layoutTableCells } from "../render/pptxTableLayout";
import type { PptxTableCell, PptxTableShape } from "../model/pptxTable";

function cell(over: Partial<PptxTableCell> = {}): PptxTableCell {
  return {
    id: "c",
    colSpan: 1,
    rowSpan: 1,
    merged: false,
    fillColor: null,
    borders: { left: null, right: null, top: null, bottom: null },
    insets: { leftEmu: 0, rightEmu: 0, topEmu: 0, bottomEmu: 0 },
    anchor: "t",
    paragraphs: [],
    ...over,
  };
}

function table(rows: PptxTableCell[][]): PptxTableShape {
  return {
    shapeId: "t",
    name: "",
    xEmu: 0,
    yEmu: 0,
    cxEmu: 4000,
    cyEmu: 2000,
    colWidthsEmu: [1000, 3000],
    rowHeightsEmu: [500, 1500],
    rows,
  };
}

describe("layoutTableCells", () => {
  it("positions cells from column/row prefix sums", () => {
    const out = layoutTableCells(table([[cell({ id: "a" }), cell({ id: "b" })]]));
    expect(out.map((l) => [l.cell.id, l.rect.leftEmu, l.rect.topEmu, l.rect.widthEmu])).toEqual([
      ["a", 0, 0, 1000],
      ["b", 1000, 0, 3000],
    ]);
  });

  it("merges span extents and skips merged continuation cells", () => {
    const out = layoutTableCells(
      table([
        [cell({ id: "a" }), cell({ id: "b" })],
        [cell({ id: "span", colSpan: 2 }), cell({ id: "cont", merged: true })],
      ]),
    );
    const span = out.find((l) => l.cell.id === "span");
    expect(span?.rect.widthEmu).toBe(4000);
    expect(span?.rect.topEmu).toBe(500);
    expect(out.find((l) => l.cell.id === "cont")).toBeUndefined();
  });
});
