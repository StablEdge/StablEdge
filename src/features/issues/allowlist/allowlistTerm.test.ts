/**
 * 派发白名单期限的纯函数：名单里一条还剩多久（是否到期听宿主的）、自己选的到期日换成当天 23:59:59
 * 且不能早于最早可选的那一天、期限单选换成到期时刻、「添加同事」不列已在名单里的人。
 */
import { describe, expect, it } from "vitest";
import { endOfLocalDay, expiresAfterDays } from "./allowlistLogic";
import {
  allowlistCandidates,
  customExpiresAt,
  customMinDate,
  remainingTerm,
  termChoiceExpiresAt,
} from "./allowlistTerm";
import { ZHOU_UUID, ZHOU_UUID_DASHED, allowlistEntry } from "./allowlistTestFixtures";
import { ALLOWLIST_REMAINING, ALLOWLIST_TERM_CHOICE } from "./constants";

/** 2026-11-16 10:00（本机时区）。 */
const NOW = new Date(2026, 10, 16, 10, 0, 0).getTime();
const WEEK = 7;

describe("remainingTerm", () => {
  it("不限期", () => {
    expect(remainingTerm(allowlistEntry({ expiresAt: null }), NOW)).toEqual({
      kind: ALLOWLIST_REMAINING.forever,
    });
  });

  it("未到期：按日历日算还剩几天", () => {
    const entry = allowlistEntry({ expiresAt: expiresAfterDays(WEEK, NOW) });
    expect(remainingTerm(entry, NOW)).toEqual({ kind: ALLOWLIST_REMAINING.days, days: WEEK });
  });

  it("今天 23:59:59 到期、宿主还没判到期：今天到期", () => {
    const entry = allowlistEntry({ expiresAt: endOfLocalDay(NOW), expired: false });
    expect(remainingTerm(entry, NOW)).toEqual({ kind: ALLOWLIST_REMAINING.today });
  });

  it("宿主判了到期就是已到期，不看本机时钟", () => {
    const entry = allowlistEntry({ expiresAt: expiresAfterDays(WEEK, NOW), expired: true });
    expect(remainingTerm(entry, NOW)).toEqual({ kind: ALLOWLIST_REMAINING.expired });
  });

  it("对方已离开企业优先于期限", () => {
    const forever = allowlistEntry({ active: false });
    const expired = allowlistEntry({ active: false, expired: true, expiresAt: NOW - 1 });
    expect(remainingTerm(forever, NOW)).toEqual({ kind: ALLOWLIST_REMAINING.gone });
    expect(remainingTerm(expired, NOW)).toEqual({ kind: ALLOWLIST_REMAINING.gone });
  });
});

describe("自己选到期日", () => {
  it("最早能选明天", () => {
    expect(customMinDate(NOW)).toBe("2026-11-17");
  });

  it("选中的那一天取 23:59:59", () => {
    expect(customExpiresAt("2026-11-17", NOW)).toBe(new Date(2026, 10, 17, 23, 59, 59).getTime());
    expect(customExpiresAt("2027-01-05", NOW)).toBe(new Date(2027, 0, 5, 23, 59, 59).getTime());
  });

  it("今天、过去的日期、不存在的日期、空值都不接受", () => {
    expect(customExpiresAt("2026-11-16", NOW)).toBeNull();
    expect(customExpiresAt("2026-11-01", NOW)).toBeNull();
    expect(customExpiresAt("2027-02-31", NOW)).toBeNull();
    expect(customExpiresAt("", NOW)).toBeNull();
  });
});

describe("termChoiceExpiresAt", () => {
  it("不限期为 null，天数档取那一天的 23:59:59", () => {
    expect(termChoiceExpiresAt(ALLOWLIST_TERM_CHOICE.forever, "", NOW)).toBeNull();
    expect(termChoiceExpiresAt(WEEK, "", NOW)).toBe(expiresAfterDays(WEEK, NOW));
  });

  it("自己选日期：填了合要求的日期才有到期时刻，没填或不晚于今天都不能提交", () => {
    const custom = ALLOWLIST_TERM_CHOICE.custom;
    expect(termChoiceExpiresAt(custom, "2026-11-17", NOW)).toBe(
      new Date(2026, 10, 17, 23, 59, 59).getTime(),
    );
    expect(termChoiceExpiresAt(custom, "", NOW)).toBeUndefined();
    expect(termChoiceExpiresAt(custom, "2026-11-16", NOW)).toBeUndefined();
  });

  it("选的不是自己选日期时，日期框里留着的值不算数", () => {
    expect(termChoiceExpiresAt(ALLOWLIST_TERM_CHOICE.forever, "2026-12-31", NOW)).toBeNull();
  });
});

describe("allowlistCandidates", () => {
  const zhou = { userUuid: ZHOU_UUID_DASHED, display: "周岚" };
  const lin = { userUuid: "u-lin", display: "林溪" };
  const wang = { userUuid: "u-wang", display: "Wang Wu" };
  const listed = new Set([ZHOU_UUID]);

  it("已在名单里的人不列（标识写法不同也认得出）", () => {
    expect(allowlistCandidates([zhou, lin], listed, "", false)).toEqual([lin]);
  });

  it("第一页按显示名过滤，不分大小写", () => {
    expect(allowlistCandidates([lin, wang], listed, " wang ", false)).toEqual([wang]);
    expect(allowlistCandidates([lin, wang], listed, "不存在", false)).toEqual([]);
  });

  it("后端搜出来的不再按显示名过滤，但仍去掉已在名单里的", () => {
    expect(allowlistCandidates([zhou, lin], listed, "lx", true)).toEqual([lin]);
  });
});
