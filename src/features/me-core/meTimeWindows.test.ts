import { describe, expect, it } from "vitest";
import { isEndTime, isStartTime, windowsFromWire, windowsToWire } from "./meTimeWindows";

describe("谷时段 24:00 换算", () => {
  it("结束可以填 24:00，开始不行", () => {
    expect(isEndTime("24:00")).toBe(true);
    expect(isEndTime("23:59")).toBe(true);
    expect(isEndTime("24:01")).toBe(false);
    expect(isStartTime("24:00")).toBe(false);
  });

  it("写出：24:00 → 00:00；整天拆成两段 MH 收的", () => {
    expect(windowsToWire([{ start: "18:00", end: "24:00", days: null }])).toEqual([
      { start: "18:00", end: "00:00" },
    ]);
    expect(windowsToWire([{ start: "00:00", end: "24:00", days: [6, 7] }])).toEqual([
      { start: "00:00", end: "12:00", weekdays: [6, 7] },
      { start: "12:00", end: "00:00", weekdays: [6, 7] },
    ]);
    expect(windowsToWire([{ start: "22:00", end: "08:00", days: null }])).toEqual([
      { start: "22:00", end: "08:00" },
    ]);
  });

  it("读回：00:00 结束显示 24:00，拆开的整天合回一段；星期不同不合", () => {
    expect(windowsFromWire([{ start: "18:00", end: "00:00", days: null }])).toEqual([
      { start: "18:00", end: "24:00", days: null },
    ]);
    expect(
      windowsFromWire([
        { start: "00:00", end: "12:00", days: [6, 7] },
        { start: "12:00", end: "00:00", days: [6, 7] },
      ]),
    ).toEqual([{ start: "00:00", end: "24:00", days: [6, 7] }]);
    expect(
      windowsFromWire([
        { start: "00:00", end: "12:00", days: [6] },
        { start: "12:00", end: "00:00", days: [7] },
      ]),
    ).toEqual([
      { start: "00:00", end: "12:00", days: [6] },
      { start: "12:00", end: "24:00", days: [7] },
    ]);
  });
});
