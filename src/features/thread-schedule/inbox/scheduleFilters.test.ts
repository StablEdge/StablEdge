import { describe, expect, it } from "vitest";
import type { ThreadScheduleDto } from "../../../generated/commands";
import { FILTER_ALL, SCHEDULE_STATUS, SCHEDULE_TARGET } from "./constants";
import {
  activeFacetCount,
  DEFAULT_SCHEDULE_FILTER,
  filterSchedules,
  groupSchedules,
  isScheduleFilterActive,
  scheduleThreadIds,
} from "./scheduleFilters";

function item(
  id: string,
  threadId: string,
  target: string,
  status: string,
  title = "",
): ThreadScheduleDto {
  return { id, thread_id: threadId, target, status, title } as ThreadScheduleDto;
}

const ITEMS = [
  item("s1", "t1", SCHEDULE_TARGET.ORIGIN_THREAD, SCHEDULE_STATUS.ACTIVE, "每日早报"),
  item("s2", "t2", SCHEDULE_TARGET.NEW_THREAD, SCHEDULE_STATUS.ACTIVE, "Weekly Report"),
  item("s3", "t1", SCHEDULE_TARGET.NEW_THREAD, SCHEDULE_STATUS.CANCELLED, "月度盘点"),
];

const ids = (list: readonly ThreadScheduleDto[]) => list.map((s) => s.id);

describe("filterSchedules", () => {
  it("默认全部", () => {
    expect(ids(filterSchedules(ITEMS, DEFAULT_SCHEDULE_FILTER))).toEqual(["s1", "s2", "s3"]);
  });

  it("按对话 / 去处 / 状态组合筛选", () => {
    expect(ids(filterSchedules(ITEMS, { ...DEFAULT_SCHEDULE_FILTER, threadId: "t1" }))).toEqual([
      "s1",
      "s3",
    ]);
    expect(
      ids(
        filterSchedules(ITEMS, {
          query: "",
          threadId: "t1",
          target: SCHEDULE_TARGET.NEW_THREAD,
          status: FILTER_ALL,
        }),
      ),
    ).toEqual(["s3"]);
    expect(
      ids(filterSchedules(ITEMS, { ...DEFAULT_SCHEDULE_FILTER, status: SCHEDULE_STATUS.ACTIVE })),
    ).toEqual(["s1", "s2"]);
  });

  it("关键词匹配定时标题与来源对话标题，不分大小写，多个词都要命中", () => {
    const titleOf = (threadId: string) => (threadId === "t1" ? "周报对话" : "");
    const query = (q: string) =>
      ids(filterSchedules(ITEMS, { ...DEFAULT_SCHEDULE_FILTER, query: q }, titleOf));
    expect(query("weekly")).toEqual(["s2"]);
    expect(query("周报")).toEqual(["s1", "s3"]);
    expect(query("周报 盘点")).toEqual(["s3"]);
    expect(query("   ")).toEqual(["s1", "s2", "s3"]);
  });

  it("筛选按钮上的数字只数结构化筛选，关键词另算生效", () => {
    expect(activeFacetCount(DEFAULT_SCHEDULE_FILTER)).toBe(0);
    expect(isScheduleFilterActive(DEFAULT_SCHEDULE_FILTER)).toBe(false);
    const withQuery = { ...DEFAULT_SCHEDULE_FILTER, query: "早报" };
    expect(activeFacetCount(withQuery)).toBe(0);
    expect(isScheduleFilterActive(withQuery)).toBe(true);
    expect(activeFacetCount({ ...withQuery, threadId: "t1", status: SCHEDULE_STATUS.PAUSED })).toBe(
      2,
    );
  });

  it("scheduleThreadIds 去重并保持首次出现顺序", () => {
    expect(scheduleThreadIds(ITEMS)).toEqual(["t1", "t2"]);
  });
});

describe("groupSchedules", () => {
  it("按生效中 / 已暂停 / 已取消排，空组不出", () => {
    const groups = groupSchedules(ITEMS);
    expect(groups.map((g) => g.status)).toEqual([
      SCHEDULE_STATUS.ACTIVE,
      SCHEDULE_STATUS.CANCELLED,
    ]);
    expect(ids(groups[0].items)).toEqual(["s1", "s2"]);
  });

  it("认不出的状态并进最后一组，不丢行", () => {
    const groups = groupSchedules([item("s9", "t1", SCHEDULE_TARGET.NEW_THREAD, "unknown")]);
    expect(groups).toHaveLength(1);
    expect(groups[0].status).toBe(SCHEDULE_STATUS.CANCELLED);
  });
});
