import { describe, expect, it } from "vitest";
import { addCell, addRows, clampRange, emptyStats, finishStats } from "./xlsx-session-query-stats.mjs";
import { buildRowIndex } from "./xlsx-session-rows.mjs";

const num = (c, n) => ({ c, s: 0, t: "n", v: String(n), n });
/** 第 r 行：A、B 两格数值 r+1、(r+1)*10。 */
const row = (r) => ({ r, cells: [num(0, r + 1), num(1, (r + 1) * 10)] });

describe("clampRange", () => {
  it("clamps whole rows / columns to the used range", () => {
    expect(clampRange({ r0: 0, r1: 1048575, c0: 2, c1: 2 }, 9, 5)).toEqual({ r0: 0, r1: 9, c0: 2, c1: 2 });
    expect(clampRange({ r0: 20, r1: 30, c0: 0, c1: 0 }, 9, 5)).toBeNull();
  });
});

describe("addCell / finishStats", () => {
  it("counts non-empty cells and sums numbers and dates only", () => {
    const acc = emptyStats();
    addCell(acc, { c: 0, s: 0, t: "n", v: "1.50", n: 1.5 });
    addCell(acc, { c: 1, s: 0, t: "d", v: "2026/1/1", n: 46023 });
    addCell(acc, { c: 2, s: 0, t: "s", v: "12" });
    addCell(acc, { c: 3, s: 0, t: "b", v: "TRUE", n: 1 });
    addCell(acc, { c: 4, s: 0, t: "n", v: "" });
    const out = finishStats(acc);
    expect(out.count).toBe(4);
    expect(out.numericCount).toBe(2);
    expect(out.sum).toBe(46024.5);
    expect(out.average).toBe(23012.25);
    expect(out.min).toBe(1.5);
    expect(out.max).toBe(46023);
  });

  it("has no average without numbers", () => {
    const acc = emptyStats();
    addCell(acc, { c: 0, s: 0, t: "s", v: "a" });
    expect(finishStats(acc)).toMatchObject({ count: 1, numericCount: 0, sum: 0, average: null });
  });
});

describe("addRows: hidden and filtered rows", () => {
  it("skips hidden rows", () => {
    const acc = emptyStats();
    addRows(acc, [row(0), row(1), row(2)], new Set([1]), null);
    expect(finishStats(acc)).toMatchObject({ count: 4, numericCount: 4, sum: 44, average: 11, min: 1, max: 30 });
  });

  it("skips rows a saved filter hid (hidden=\"1\" in the sheet XML, read through the row index)", () => {
    const xml =
      "<worksheet><sheetData>" +
      '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' +
      '<row r="2"><c r="A2"><v>1</v></c></row>' +
      '<row r="3" hidden="1"><c r="A3"><v>2</v></c></row>' +
      '<row r="4" hidden="true"><c r="A4"><v>3</v></c></row>' +
      '<row r="5"><c r="A5"><v>4</v></c></row>' +
      '</sheetData><autoFilter ref="A1:A5"><filterColumn colId="0"><filters><filter val="1"/><filter val="4"/></filters></filterColumn></autoFilter></worksheet>';
    const index = buildRowIndex(Buffer.from(xml));
    expect(index.hiddenRows).toEqual([2, 3]);
    const acc = emptyStats();
    addRows(acc, [1, 2, 3, 4].map((r) => ({ r, cells: [num(0, r)] })), new Set(index.hiddenRows), null);
    expect(finishStats(acc)).toMatchObject({ count: 2, numericCount: 2, sum: 5 });
  });

  it("dedupes overlapping blocks and still skips hidden rows in the overlap", () => {
    // 块 1 = 第 0–2 行，块 2 = 第 1–3 行；第 2 行隐藏
    const hidden = new Set([2]);
    const seen = new Set();
    const acc = emptyStats();
    addRows(acc, [row(0), row(1), row(2)], hidden, seen);
    addRows(acc, [row(1), row(2), row(3)], hidden, seen);
    // 可见且各算一次：第 0、1、3 行，各 2 格
    expect(finishStats(acc)).toMatchObject({ count: 6, numericCount: 6, sum: 77 });
  });

  it("counts nothing when every row is hidden", () => {
    const acc = emptyStats();
    addRows(acc, [row(0), row(1)], new Set([0, 1]), new Set());
    expect(finishStats(acc)).toEqual({ count: 0, numericCount: 0, sum: 0, min: null, max: null, average: null });
  });
});
