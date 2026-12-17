import { afterEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import zhPages from "../../../i18n/locales/zh-CN/pages.json";
import { DUE_DEFAULT_HOUR } from "./constants";
import { formatDueAbsolute, formatDueFull, toOffsetIso } from "./dueFormat";
import { dueAtInDays } from "./dueOptions";

/** 用 zh-CN 文案做插值，验证实际显示出来的字。 */
const PAGES: Record<string, string> = zhPages;
const t = ((key: string, options?: Record<string, unknown>) =>
  (PAGES[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ""),
  )) as unknown as TFunction<"pages">;

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 11, 4, 10, 30);

describe("formatDueFull", () => {
  it("always shows the 18:00 clock time with the month and day", () => {
    const due = dueAtInDays(1, NOW);
    expect(new Date(due).getHours()).toBe(DUE_DEFAULT_HOUR);
    const text = formatDueFull(due, NOW, "zh-CN", t);
    expect(text).toContain("11月5日");
    expect(text).toContain("18:00");
    expect(text).toContain("明天");
    expect(formatDueAbsolute(due, NOW, "en-US")).toMatch(/Nov 5.*18:00/);
  });

  it("appends the relative hint and the overdue warning", () => {
    expect(formatDueFull(at(2026, 11, 7, 18), NOW, "zh-CN", t)).toBe("11月7日 18:00 · 3 天后");
    expect(formatDueFull(at(2026, 11, 2, 18), NOW, "zh-CN", t)).toBe("11月2日 18:00 · 已逾期 2 天");
    expect(formatDueFull(at(2026, 11, 4, 18), NOW, "zh-CN", t)).toBe("11月4日 18:00 · 今天");
  });

  it("drops the hint beyond a week, adds the year across years, and shows none when unset", () => {
    expect(formatDueFull(at(2026, 11, 20, 18), NOW, "zh-CN", t)).toBe("11月20日 18:00");
    expect(formatDueFull(at(2027, 1, 15, 18), NOW, "zh-CN", t)).toBe("2027年1月15日 18:00");
    expect(formatDueFull(null, NOW, "zh-CN", t)).toBe("不设");
  });
});

describe("toOffsetIso", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes local wall time with the local offset, never Z", () => {
    const due = at(2026, 11, 5, DUE_DEFAULT_HOUR);
    const iso = toOffsetIso(due);
    expect(iso).toMatch(/^2026-11-05T18:00:00[+-]\d{2}:\d{2}$/);
    expect(iso.endsWith("Z")).toBe(false);
    expect(Date.parse(iso)).toBe(due);
  });

  it("formats positive, negative and half-hour offsets", () => {
    const spy = vi.spyOn(Date.prototype, "getTimezoneOffset");
    spy.mockReturnValue(-480);
    expect(toOffsetIso(at(2026, 11, 5, 18))).toBe("2026-11-05T18:00:00+08:00");
    spy.mockReturnValue(300);
    expect(toOffsetIso(at(2026, 11, 5, 18))).toBe("2026-11-05T18:00:00-05:00");
    spy.mockReturnValue(-330);
    expect(toOffsetIso(at(2026, 11, 5, 18))).toBe("2026-11-05T18:00:00+05:30");
  });
});
