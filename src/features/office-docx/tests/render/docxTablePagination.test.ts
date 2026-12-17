import { describe, expect, it } from "vitest";
import type { DocxBlock, DocxTableRow } from "../../../../generated/commands";
import { headerRowsOf, rowCut, rowCutAt, rowSplittable } from "../../ui/docxTablePagination";

type DocxTableBlockModel = Extract<DocxBlock, { kind: "table" }>;

function row(id: string, ext: Record<string, unknown> = {}): DocxTableRow {
  return { id, cells: [], ...ext } as unknown as DocxTableRow;
}

describe("docxTablePagination", () => {
  // y1 / y2 实测：WPS 把本页放得下的整行文字留在本页，其余续排；行带按整行高算。
  const bands = [
    { top: 0, bottom: 20 },
    { top: 20, bottom: 40 },
    { top: 40, bottom: 60 },
    { top: 60, bottom: 80 },
  ];

  it("rowCut 在本页底以内最后一条整行带之后断开", () => {
    expect(rowCut(bands, 0, 45, false)).toEqual({ cut: 40, next: 2 });
    expect(rowCut(bands, 2, 75, true)).toEqual({ cut: 60, next: 3 });
  });

  it("rowCut 一条都放不下：不在页顶返回 null，在页顶硬放一条", () => {
    expect(rowCut(bands, 0, 10, false)).toBeNull();
    expect(rowCut(bands, 0, 10, true)).toEqual({ cut: 20, next: 1 });
  });

  it("rowCut 全部放得下返回 null", () => {
    expect(rowCut(bands, 1, 100, false)).toBeNull();
  });

  // x5_inline_e42：首行一堆空段、文字在最下面；文字行断不开时在空段之间断开。
  const sets = {
    text: [
      { top: 0, bottom: 20 },
      { top: 200, bottom: 220 },
    ],
    all: [
      { top: 0, bottom: 20 },
      { top: 20, bottom: 40 },
      { top: 40, bottom: 60 },
      { top: 200, bottom: 220 },
    ],
  };

  it("rowCutAt 文字行断得开时只按文字行断", () => {
    expect(rowCutAt(sets, null, 210, false)).toBe(110);
  });

  it("rowCutAt 文字行断不开时在空段之间断开", () => {
    expect(rowCutAt(sets, 20, 50, false)).toBe(40);
  });

  it("rowCutAt 从上次断点之后的第一条接着找（行带重叠不到 1px 也不跳行）", () => {
    const overlap = {
      text: [
        { top: 0, bottom: 20.5 },
        { top: 200, bottom: 220 },
      ],
      all: [
        { top: 0, bottom: 20.5 },
        { top: 20, bottom: 40 },
        { top: 40, bottom: 60 },
        { top: 200, bottom: 220 },
      ],
    };
    expect(rowCutAt(overlap, 20.25, 45, false)).toBe(40);
  });

  it("rowCutAt 空段断点只认下一条文字行之前的：文字之后只剩空段时照原口径不断", () => {
    const tail = {
      text: [{ top: 0, bottom: 20 }],
      all: [
        { top: 0, bottom: 20 },
        { top: 20, bottom: 40 },
        { top: 40, bottom: 60 },
      ],
    };
    expect(rowCutAt(tail, null, 50, false)).toBeNull();
    expect(rowCutAt(tail, 20, 50, false)).toBeNull();
  });

  it("rowCutAt 都断不开：页顶按文字行硬放一条，不在页顶返回 null", () => {
    expect(rowCutAt(sets, null, 10, false)).toBeNull();
    expect(rowCutAt(sets, null, 10, true)).toBe(110);
  });

  it("rowSplittable：cantSplit 与固定行高不在行内断开", () => {
    expect(rowSplittable(row("r1"))).toBe(true);
    expect(rowSplittable(row("r2", { cantSplit: true }))).toBe(false);
    expect(rowSplittable(row("r3", { heightRule: "exact" }))).toBe(false);
    expect(rowSplittable(row("r4", { heightRule: "auto" }))).toBe(true);
  });

  it("headerRowsOf 只取表格开头连续的标题行", () => {
    const rows = [
      row("h1", { header: true }),
      row("h2", { header: true }),
      row("b1"),
      row("h3", { header: true }),
    ];
    const table = { kind: "table", id: "t1", rows } as unknown as DocxTableBlockModel;
    expect(headerRowsOf(table).map((r) => r.id)).toEqual(["h1", "h2"]);
  });
});
