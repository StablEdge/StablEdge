import { describe, expect, it } from "vitest";
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxSelection } from "../interaction/selectionTypes";
import {
  formatStatNumber,
  statsQuery,
  statsRanges,
  statsView,
  visibleStatsRanges,
  XLSX_STATS_MAX_BLOCKS,
} from "./selectionStats";

function selection(ranges: XlsxRange[], object: XlsxSelection["object"] = null): XlsxSelection {
  const pos = { row: ranges[0]?.r0 ?? 0, col: ranges[0]?.c0 ?? 0 };
  return { ranges, activeRange: 0, active: pos, anchor: pos, mode: "cells", object };
}

const stats = (count: number, numericCount: number, sum: number) => ({
  count,
  numericCount,
  sum,
  average: numericCount > 0 ? sum / numericCount : null,
  min: null,
  max: null,
});

describe("statsRanges", () => {
  it("skips a single cell, an object selection and no selection", () => {
    expect(statsRanges(null)).toBeNull();
    expect(statsRanges(selection([{ r0: 1, c0: 1, r1: 1, c1: 1 }]))).toBeNull();
    const block = { r0: 0, c0: 0, r1: 3, c1: 0 };
    expect(statsRanges(selection([block], { objectId: "d1#2" }))).toBeNull();
    expect(statsRanges(selection([block]))).toEqual([block]);
  });

  it("keeps multi-range selections even if each block is one cell", () => {
    const ranges = [
      { r0: 0, c0: 0, r1: 0, c1: 0 },
      { r0: 2, c0: 2, r1: 2, c1: 2 },
    ];
    expect(statsRanges(selection(ranges))).toEqual(ranges);
  });
});

describe("statsView", () => {
  it("hides when fewer than two cells have content", () => {
    expect(statsView(null)).toBeNull();
    expect(statsView(stats(1, 1, 5))).toBeNull();
  });

  it("shows only the count for text-only selections", () => {
    expect(statsView(stats(3, 0, 0))).toEqual({ average: null, count: 3, sum: null });
  });

  it("shows average, count and sum when numbers are present", () => {
    expect(statsView(stats(3, 2, 7))).toEqual({ average: 3.5, count: 3, sum: 7 });
  });
});

// 行号都是 0 基、两端包含（filterRows 的 visibleRows 和 XlsxRange 同一基准）
const LAST_ROW = 1048575;
const span = (start: number, end: number) => ({ start, end });

describe("visibleStatsRanges / statsQuery with a filter", () => {
  it("cuts a block to the visible rows, dropping filtered first and last rows", () => {
    // 第 1 行和第 8 行被筛掉
    const visible = [span(0, 0), span(2, 3), span(5, 7), span(9, LAST_ROW)];
    expect(visibleStatsRanges([{ r0: 1, c0: 0, r1: 8, c1: 2 }], visible)).toEqual([
      { r0: 2, c0: 0, r1: 3, c1: 2 },
      { r0: 5, c0: 0, r1: 7, c1: 2 },
    ]);
  });

  it("skips the query when the whole block is filtered out", () => {
    const visible = [span(0, 0), span(2, LAST_ROW)];
    expect(statsQuery("s1", selection([{ r0: 1, c0: 0, r1: 1, c1: 3 }]), visible)).toBeNull();
  });

  it("cuts every block of a multi-range selection and drops fully filtered blocks", () => {
    const visible = [span(0, 1), span(4, 4), span(10, LAST_ROW)];
    const query = statsQuery(
      "s1",
      selection([
        { r0: 0, c0: 0, r1: 4, c1: 0 },
        { r0: 5, c0: 2, r1: 9, c1: 2 }, // 整块被筛掉
        { r0: 3, c0: 4, r1: 12, c1: 5 },
      ]),
      visible,
    );
    expect(query).toEqual({
      kind: "stats",
      sheetId: "s1",
      ranges: [
        { r0: 0, c0: 0, r1: 1, c1: 0 },
        { r0: 4, c0: 0, r1: 4, c1: 0 },
        { r0: 4, c0: 4, r1: 4, c1: 5 },
        { r0: 10, c0: 4, r1: 12, c1: 5 },
      ],
    });
  });

  it("sends the selection unchanged without a filter", () => {
    const ranges = [
      { r0: 0, c0: 0, r1: 3, c1: 0 },
      { r0: 2, c0: 0, r1: 5, c1: 1 },
    ];
    const query = statsQuery("s1", selection(ranges), null);
    expect(query).toStrictEqual({ kind: "stats", sheetId: "s1", ranges });
    expect(Object.keys(query!).sort()).toEqual(["kind", "ranges", "sheetId"]);
  });

  it("sends nothing past the block limit", () => {
    // 隔行可见：第 0、2、4…行
    const everyOther = (n: number) => Array.from({ length: n }, (_, i) => span(2 * i, 2 * i));
    const block = (n: number) => [{ r0: 0, c0: 0, r1: 2 * n, c1: 0 }];
    expect(
      visibleStatsRanges(block(XLSX_STATS_MAX_BLOCKS), everyOther(XLSX_STATS_MAX_BLOCKS)),
    ).toHaveLength(XLSX_STATS_MAX_BLOCKS);
    const tooMany = everyOther(XLSX_STATS_MAX_BLOCKS + 1);
    expect(visibleStatsRanges(block(XLSX_STATS_MAX_BLOCKS + 1), tooMany)).toBeNull();
    expect(statsQuery("s1", selection(block(XLSX_STATS_MAX_BLOCKS + 1)), tooMany)).toBeNull();
  });
});

describe("formatStatNumber", () => {
  it("groups digits and trims float noise", () => {
    expect(formatStatNumber(1234567.5, "en-US")).toBe("1,234,567.5");
    expect(formatStatNumber(0.1 + 0.2, "en-US")).toBe("0.3");
  });

  it("rounds to 10 significant digits like Excel's General format", () => {
    // AVERAGE(10, 20, 20)：Excel 状态栏显示 16.66666667，不是 16.6666666667
    expect(formatStatNumber(50 / 3, "en-US")).toBe("16.66666667");
    expect(formatStatNumber(-50 / 3, "en-US")).toBe("-16.66666667");
    expect(formatStatNumber(1 / 3, "en-US")).toBe("0.3333333333");
    expect(formatStatNumber(2 / 3, "en-US")).toBe("0.6666666667");
    expect(formatStatNumber(123456.789012345, "en-US")).toBe("123,456.789");
    expect(formatStatNumber(0.000123456789012, "en-US")).toBe("0.000123456789");
  });

  it("keeps every integer digit of large values and drops the fraction", () => {
    expect(formatStatNumber(12345678901.75, "en-US")).toBe("12,345,678,902");
    expect(formatStatNumber(9999999999.5, "en-US")).toBe("10,000,000,000");
    expect(formatStatNumber(42, "en-US")).toBe("42");
  });
});
