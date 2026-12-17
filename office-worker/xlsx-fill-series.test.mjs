import { describe, expect, it } from "vitest";
import { FILL_CELL_TYPE, FILL_MODE, extendFillLine } from "./xlsx-fill-series.mjs";

const num = (value) => ({ type: FILL_CELL_TYPE.NUMBER, value });
const date = (value) => ({ type: FILL_CELL_TYPE.DATE, value });
const text = (value) => ({ type: FILL_CELL_TYPE.TEXT, value });
const values = (items) => items.map((item) => item.value);

// 2025-01-01 的 1900 日期系统序列号。
const JAN_1_2025 = 45658;

describe("extendFillLine numbers", () => {
  it("copies a single number by default and counts up in series mode", () => {
    expect(values(extendFillLine([num(5)], 3))).toEqual([5, 5, 5]);
    expect(values(extendFillLine([num(5)], 3, { mode: FILL_MODE.SERIES }))).toEqual([6, 7, 8]);
  });

  it("keeps the step of an arithmetic sequence without float noise", () => {
    expect(values(extendFillLine([num(1), num(3)], 3))).toEqual([5, 7, 9]);
    expect(values(extendFillLine([num(0.1), num(0.2)], 2))).toEqual([0.3, 0.4]);
  });

  it("extends uneven numbers by the least-squares trend", () => {
    const [next] = extendFillLine([num(1), num(2), num(4)], 1);
    expect(next.value).toBeCloseTo(16 / 3, 10);
  });

  it("fills backward with signed offsets", () => {
    const out = extendFillLine([num(1), num(2)], 2, { backward: true });
    expect(values(out)).toEqual([0, -1]);
    expect(out.map((item) => [item.sourceIndex, item.offset])).toEqual([
      [1, -2],
      [0, -2],
    ]);
  });

  it("copies cyclically in copy mode", () => {
    expect(values(extendFillLine([num(1), num(2)], 3, { mode: FILL_MODE.COPY }))).toEqual([1, 2, 1]);
  });
});

describe("extendFillLine dates", () => {
  it("adds one day to a single date", () => {
    expect(values(extendFillLine([date(JAN_1_2025 + 14)], 2))).toEqual([
      JAN_1_2025 + 15,
      JAN_1_2025 + 16,
    ]);
  });

  it("steps by month when the day of month repeats", () => {
    const jan15 = JAN_1_2025 + 14;
    const feb15 = jan15 + 31;
    const mar15 = feb15 + 28;
    expect(values(extendFillLine([date(jan15), date(feb15)], 2))).toEqual([mar15, mar15 + 31]);
  });

  it("clamps to the last day of shorter months", () => {
    const aug31 = 45900;
    const oct31 = 45961;
    const dec31 = 46022;
    const feb28Next = 46081;
    expect(values(extendFillLine([date(aug31), date(oct31)], 2))).toEqual([dec31, feb28Next]);
  });
});

describe("extendFillLine text", () => {
  it("cycles built-in lists and keeps the case style", () => {
    expect(values(extendFillLine([text("Mon")], 2))).toEqual(["Tue", "Wed"]);
    expect(values(extendFillLine([text("MON"), text("WED")], 2))).toEqual(["FRI", "SUN"]);
    expect(values(extendFillLine([text("周五")], 3))).toEqual(["周六", "周日", "周一"]);
    expect(values(extendFillLine([text("十一月")], 2))).toEqual(["十二月", "一月"]);
    expect(values(extendFillLine([text("Q3")], 2))).toEqual(["Q4", "Q1"]);
  });

  it("counts the trailing number and keeps zero padding", () => {
    expect(values(extendFillLine([text("第1组")], 2))).toEqual(["第2组", "第3组"]);
    expect(values(extendFillLine([text("Item 007"), text("Item 009")], 2))).toEqual([
      "Item 011",
      "Item 013",
    ]);
    expect(values(extendFillLine([text("ID12345678901234567890")], 1))).toEqual([
      "ID12345678901234567891",
    ]);
  });

  it("never goes negative when filling text numbers backward", () => {
    expect(values(extendFillLine([text("Item1")], 3, { backward: true }))).toEqual([
      "Item0",
      "Item1",
      "Item2",
    ]);
  });

  it("treats mixed sources as one series per cell", () => {
    expect(values(extendFillLine([num(1), text("a")], 4))).toEqual([2, "a", 3, "a"]);
    expect(values(extendFillLine([text("a1"), text("b1")], 2))).toEqual(["a2", "b2"]);
  });
});

describe("extendFillLine formulas and edges", () => {
  it("keeps the source formula and reports the offset", () => {
    const out = extendFillLine([{ type: FILL_CELL_TYPE.FORMULA, value: "3", formula: "A1+1" }], 2);
    expect(out.map((item) => [item.formula, item.offset])).toEqual([
      ["A1+1", 1],
      ["A1+1", 2],
    ]);
  });

  it("returns nothing for empty input", () => {
    expect(extendFillLine([], 3)).toEqual([]);
    expect(extendFillLine([num(1)], 0)).toEqual([]);
  });
});
