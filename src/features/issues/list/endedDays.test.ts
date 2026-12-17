import { describe, expect, it } from "vitest";
import { DAY_MS } from "../constants";
import { issueRecord } from "../issueTestFixtures";
import { ENDED_RECENT_DAYS } from "./endedConstants";
import { endedAtOf, endedBandOf, endedBands, endedPage } from "./endedDays";
import { issueRow } from "./groupRows";

// 本地时间某天中午，离日界线足够远，不受时区影响。
const NOW = new Date(2025, 10, 23, 12, 0).getTime();
const ended = (id: string, daysAgo: number) =>
  issueRow(
    issueRecord({
      id,
      status: "ended",
      endedAt: NOW - daysAgo * DAY_MS,
      updatedAt: NOW - daysAgo * DAY_MS,
    }),
  );
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

describe("已结束分段与分批（待办历史 F6）", () => {
  it("今天 / 最近 7 天 / 更早，第 7 天还算最近，落在将来的算今天", () => {
    expect(endedBandOf(NOW + DAY_MS, NOW)).toBe("today");
    expect(endedBandOf(NOW, NOW)).toBe("today");
    expect(endedBandOf(NOW - DAY_MS, NOW)).toBe("recent");
    expect(endedBandOf(NOW - ENDED_RECENT_DAYS * DAY_MS, NOW)).toBe("recent");
    expect(endedBandOf(NOW - (ENDED_RECENT_DAYS + 1) * DAY_MS, NOW)).toBe("earlier");
  });

  it("任务看结束时间，没有时退回最后更新时间", () => {
    const row = ended("a", 3);
    expect(endedAtOf(row)).toBe(NOW - 3 * DAY_MS);
    const legacy = issueRow(issueRecord({ id: "b", endedAt: null, updatedAt: NOW - DAY_MS }));
    expect(endedAtOf(legacy)).toBe(NOW - DAY_MS);
  });

  it("段内保持原顺序，空段不出现", () => {
    const rows = [ended("t1", 0), ended("old", 30), ended("t2", 0)];
    const bands = endedBands(rows, NOW);
    expect(bands.map((band) => band.key)).toEqual(["today", "earlier"]);
    expect(ids(bands[0].rows)).toEqual(["t1", "t2"]);
  });

  it("只画前 limit 条；正在看的在后面时画到它为止", () => {
    const rows = Array.from({ length: 5 }, (_, index) => ended(`r${index}`, index));
    expect(endedPage(rows, 2, null, NOW)).toMatchObject({ shown: 2, total: 5 });
    expect(endedPage(rows, 2, "r3", NOW).shown).toBe(4);
    expect(endedPage(rows, 2, "gone", NOW).shown).toBe(2);
    expect(endedPage(rows, 10, null, NOW).shown).toBe(5);
  });
});
