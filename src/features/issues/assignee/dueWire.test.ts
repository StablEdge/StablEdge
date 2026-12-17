/**
 * 截止的线上形态：UB 返回 UTC，桌面按本机时区显示；发出时带本机偏移。
 * 用 `process.env.TZ` 固定到两个非 UTC 时区各跑一组，跑完还原。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import zhPages from "../../../i18n/locales/zh-CN/pages.json";
import { formatDueFull } from "./dueFormat";
import { parseDueWire, toDueWire } from "./dueWire";

const PAGES: Record<string, string> = zhPages;
const t = ((key: string, options?: Record<string, unknown>) =>
  (PAGES[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ""),
  )) as unknown as TFunction<"pages">;

/** 2026-11-05 10:00 UTC。 */
const UTC_10 = Date.UTC(2026, 10, 5, 10, 0, 0);

interface ZoneCase {
  zone: string;
  /** UTC_10 在该时区的本地写法。 */
  localText: string;
  /** UTC_10 换成该时区后的带偏移 ISO。 */
  offsetIso: string;
  /** 「当前」时刻：该时区 2026-11-04 12:00。 */
  now: number;
}

const CASES: ZoneCase[] = [
  {
    zone: "Asia/Shanghai",
    localText: "11月5日 18:00 · 明天",
    offsetIso: "2026-11-05T18:00:00+08:00",
    now: Date.UTC(2026, 10, 4, 4, 0, 0),
  },
  {
    zone: "America/New_York",
    localText: "11月5日 05:00 · 明天",
    offsetIso: "2026-11-05T05:00:00-05:00",
    now: Date.UTC(2026, 10, 4, 17, 0, 0),
  },
];

describe.each(CASES)("due wire in $zone", ({ zone, localText, offsetIso, now }) => {
  const previous = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = zone;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });

  it("parses Z, explicit offsets, offset-less (as UTC) and plain ms to the same instant", () => {
    expect(parseDueWire("2026-11-05T10:00:00Z")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05T10:00:00.000z")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05T18:00:00+08:00")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05T18:00:00+0800")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05T05:00:00-05:00")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05T10:00:00")).toBe(UTC_10);
    expect(parseDueWire("2026-11-05")).toBe(Date.UTC(2026, 10, 5));
    expect(parseDueWire(UTC_10)).toBe(UTC_10);
    expect(parseDueWire(String(UTC_10))).toBe(UTC_10);
  });

  it("returns null for empty and invalid input without throwing", () => {
    for (const bad of [null, undefined, "", "  ", "soon", "2026-13-01T00:00:00Z", "2026-02-31"]) {
      expect(parseDueWire(bad)).toBeNull();
    }
    expect(parseDueWire("2026-11-05T25:00:00Z")).toBeNull();
    expect(parseDueWire(Number.NaN)).toBeNull();
    expect(parseDueWire({})).toBeNull();
  });

  it("shows a UTC string from UB in the local zone", () => {
    const dueAt = parseDueWire("2026-11-05T10:00:00Z");
    expect(formatDueFull(dueAt, now, "zh-CN", t)).toBe(localText);
  });

  it("sends with the local offset and round-trips", () => {
    expect(toDueWire(UTC_10)).toBe(offsetIso);
    expect(toDueWire(null)).toBeNull();
    expect(parseDueWire(toDueWire(UTC_10))).toBe(UTC_10);
  });
});
