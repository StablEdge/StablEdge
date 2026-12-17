import { describe, expect, it } from "vitest";
import type { Thread } from "../../entities/chat/types";
import {
  THREAD_GROUP_RECENT_MS,
  THREAD_GROUP_WITHIN_MS,
  THREAD_TIME_GROUP,
  filterThreadsByProject,
  groupIdForUpdatedAt,
  groupThreadsByTime,
} from "./threadTimeGroups";

function thread(id: string, updatedAt: number, workspaceUuid?: string | null): Thread {
  return {
    id,
    title: id,
    createdAt: updatedAt,
    updatedAt,
    workspaceUuid,
  };
}

const HOUR = 60 * 60 * 1000;

describe("groupIdForUpdatedAt", () => {
  // 固定 now 在某天中午，规避跨天边界把"几小时前"误判。
  const now = new Date(2026, 5, 4, 12, 0, 0).getTime();

  it("距今 < 2h 归为最近", () => {
    expect(groupIdForUpdatedAt(now - 1, now)).toBe(THREAD_TIME_GROUP.RECENT);
    expect(groupIdForUpdatedAt(now - (THREAD_GROUP_RECENT_MS - 1), now)).toBe(
      THREAD_TIME_GROUP.RECENT,
    );
  });

  it("2h–10h 归为 2 小时组", () => {
    expect(groupIdForUpdatedAt(now - THREAD_GROUP_RECENT_MS, now)).toBe(
      THREAD_TIME_GROUP.WITHIN_2H,
    );
    expect(groupIdForUpdatedAt(now - (THREAD_GROUP_WITHIN_MS - 1), now)).toBe(
      THREAD_TIME_GROUP.WITHIN_2H,
    );
  });

  it(">10h 但仍是今天 归为 10 小时组", () => {
    // now 为中午 12 点，今天 0 点 = now - 12h（>10h 且同日）。
    const earlyToday = new Date(2026, 5, 4, 0, 30, 0).getTime();
    expect(groupIdForUpdatedAt(earlyToday, now)).toBe(THREAD_TIME_GROUP.WITHIN_10H);
  });

  it("昨天的日历日 归为昨天", () => {
    const yesterday = new Date(2026, 5, 3, 20, 0, 0).getTime();
    expect(groupIdForUpdatedAt(yesterday, now)).toBe(THREAD_TIME_GROUP.YESTERDAY);
  });

  it("更早 归为之前", () => {
    const older = new Date(2026, 5, 1, 9, 0, 0).getTime();
    expect(groupIdForUpdatedAt(older, now)).toBe(THREAD_TIME_GROUP.EARLIER);
  });
});

describe("filterThreadsByProject", () => {
  it("按 workspaceUuid 过滤，null/undefined 视为全局且彼此相等", () => {
    const threads = [
      thread("a", 1, "ws-1"),
      thread("b", 2, "ws-2"),
      thread("c", 3, null),
      thread("d", 4, undefined),
    ];
    expect(filterThreadsByProject(threads, "ws-1").map((t) => t.id)).toEqual(["a"]);
    expect(filterThreadsByProject(threads, null).map((t) => t.id)).toEqual(["c", "d"]);
    expect(filterThreadsByProject(threads, undefined).map((t) => t.id)).toEqual(["c", "d"]);
  });
});

describe("groupThreadsByTime", () => {
  const now = new Date(2026, 5, 4, 12, 0, 0).getTime();

  it("仅返回非空分组，固定由近及远顺序，组内按 updatedAt 倒序", () => {
    const threads = [
      thread("recent-old", now - HOUR),
      thread("recent-new", now - 60 * 1000),
      thread("earlier", new Date(2026, 5, 1, 9, 0, 0).getTime()),
    ];
    const groups = groupThreadsByTime(threads, now);
    expect(groups.map((g) => g.id)).toEqual([THREAD_TIME_GROUP.RECENT, THREAD_TIME_GROUP.EARLIER]);
    expect(groups[0].threads.map((t) => t.id)).toEqual(["recent-new", "recent-old"]);
  });

  it("空输入返回空数组", () => {
    expect(groupThreadsByTime([], now)).toEqual([]);
  });
});
