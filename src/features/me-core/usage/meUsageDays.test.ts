import { describe, expect, it } from "vitest";
import { localMidnightIso, type MeUsageGroup } from "./meUsageApi";
import {
  ME_USAGE_YEAR_DAYS,
  buildUsageYear,
  latestUsageCurrency,
  usageLevel,
  usageLevelCuts,
  usageMonthMarks,
  usageWeekColumns,
  usageWeekdayRow,
} from "./meUsageDays";

const TODAY = new Date(2026, 11, 14); // 周一

function group(day: string, extra: Partial<MeUsageGroup> = {}): MeUsageGroup {
  return { key: { day }, calls: 5, errors: 1, unpriced_calls: 0, total_tokens: 1000, ...extra };
}

describe("buildUsageYear", () => {
  it("covers 365 days ending today, failed calls hidden, missing days as 0", () => {
    const groups = new Map([
      ["2026-12-14", group("2026-12-14", { amounts: [{ currency: "CNY", amount: "0.5" }] })],
    ]);
    const days = buildUsageYear(TODAY, groups, null);
    expect(days).toHaveLength(ME_USAGE_YEAR_DAYS);
    expect(days[0].key).toBe("2025-12-15");
    const today = days[days.length - 1];
    expect(today).toMatchObject({
      key: "2026-12-14",
      ago: 0,
      calls: 4,
      tokens: 1000,
      outside: false,
    });
    expect(days[10]).toMatchObject({ calls: 0, tokens: 0, amounts: [] });
  });

  it("marks days older than the retention window as outside, without data", () => {
    const groups = new Map([["2026-11-01", group("2026-11-01")]]);
    const days = buildUsageYear(TODAY, groups, 30);
    const old = days.find((day) => day.key === "2026-11-01");
    expect(old).toMatchObject({ outside: true, calls: 0, tokens: 0 });
    expect(days.find((day) => day.ago === 29)?.outside).toBe(false);
  });

  it("falls back to input + output when total_tokens is missing", () => {
    const groups = new Map([
      [
        "2026-12-14",
        group("2026-12-14", { total_tokens: undefined, input_tokens: 30, output_tokens: 12 }),
      ],
    ]);
    expect(buildUsageYear(TODAY, groups, null).at(-1)?.tokens).toBe(42);
  });
});

describe("levels", () => {
  it("splits non-zero days by quartiles; zero stays empty", () => {
    const days = buildUsageYear(
      TODAY,
      new Map(
        [1, 2, 3, 4, 5, 6, 7, 8].map((n) => {
          const key = `2026-12-0${n}`;
          return [key, group(key, { total_tokens: n * 100 })];
        }),
      ),
      null,
    );
    const cuts = usageLevelCuts(days);
    expect(cuts).toEqual([300, 500, 700]);
    expect(usageLevel(0, cuts)).toBe(0);
    expect(usageLevel(100, cuts)).toBe(1);
    expect(usageLevel(800, cuts)).toBe(4);
    expect(usageLevelCuts(buildUsageYear(TODAY, new Map(), null))).toEqual([]);
  });
});

describe("week layout", () => {
  const days = buildUsageYear(TODAY, new Map(), null);

  it("starts the first column on the week start and pads the tail", () => {
    const monday = usageWeekColumns(days, 1);
    // 2025-12-15 是周一：周一开头时第一列没有空位。
    expect(monday[0][0]?.key).toBe("2025-12-15");
    const sunday = usageWeekColumns(days, 0);
    expect(sunday[0][0]).toBeNull();
    expect(sunday[0][1]?.key).toBe("2025-12-15");
    expect(sunday.every((column) => column.length === 7)).toBe(true);
  });

  it("labels months only where the 1st falls, including the last months", () => {
    const marks = usageMonthMarks(usageWeekColumns(days, 1)).map(({ date }) => date.getMonth());
    expect(marks).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("labels Mon / Wed / Fri whatever the week start", () => {
    const labeled = (start: number) =>
      [0, 1, 2, 3, 4, 5, 6].filter((row) => usageWeekdayRow(start, row).labeled);
    expect(labeled(1)).toEqual([0, 2, 4]);
    expect(labeled(0)).toEqual([1, 3, 5]);
  });
});

describe("currency and time", () => {
  it("takes the latest priced day's biggest currency", () => {
    const groups = new Map([
      ["2026-12-01", group("2026-12-01", { amounts: [{ currency: "USD", amount: "1" }] })],
      [
        "2026-12-10",
        group("2026-12-10", {
          amounts: [
            { currency: "CNY", amount: "3.2" },
            { currency: "USD", amount: "0.1" },
          ],
        }),
      ],
    ]);
    expect(latestUsageCurrency(buildUsageYear(TODAY, groups, null))).toBe("CNY");
    expect(latestUsageCurrency(buildUsageYear(TODAY, new Map(), null))).toBeNull();
  });

  it("writes local midnight with the offset of that moment", () => {
    expect(localMidnightIso(TODAY)).toMatch(/^2026-12-14T00:00:00[+-]\d{2}:\d{2}$/);
  });
});
