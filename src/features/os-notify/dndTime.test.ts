import { describe, expect, it } from "vitest";
import {
  clockText,
  dndClockOptions,
  morningClockText,
  nextMorningUntil,
  pauseForHoursUntil,
  untilClockText,
} from "./dndTime";

const HOUR = 3_600_000;

describe("免打扰时间", () => {
  it("时段下拉每半小时一项，覆盖默认的 22:00 和 08:00", () => {
    const options = dndClockOptions();
    expect(options).toHaveLength(48);
    expect(options.slice(0, 2)).toEqual(["00:00", "00:30"]);
    expect(options.at(-1)).toBe("23:30");
    expect(options).toContain("22:00");
    expect(options).toContain("08:00");
  });

  it("暂停 1 小时", () => {
    expect(pauseForHoursUntil(1_000)).toBe(1_000 + HOUR);
  });

  it("暂停到早上 8 点：还没到今天 8 点就是今天，否则明天；跨月跨年按本机日历", () => {
    const early = new Date(2025, 11, 1, 7, 59).getTime();
    expect(nextMorningUntil(early)).toBe(new Date(2025, 11, 1, 8).getTime());
    const exactly = new Date(2025, 11, 1, 8).getTime();
    expect(nextMorningUntil(exactly)).toBe(new Date(2025, 11, 2, 8).getTime());
    const newYearEve = new Date(2025, 11, 31, 22).getTime();
    expect(nextMorningUntil(newYearEve)).toBe(new Date(2026, 0, 1, 8).getTime());
  });

  it("钟点写成 HH:MM", () => {
    expect(clockText(9, 5)).toBe("09:05");
    expect(morningClockText()).toBe("08:00");
    expect(untilClockText(new Date(2025, 0, 1, 23, 30).getTime())).toBe("23:30");
  });
});
