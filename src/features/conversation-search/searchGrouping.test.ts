import { describe, expect, it } from "vitest";
import type { Thread } from "../../entities/chat/types";
import type { ThreadSearchHit, WorkspaceInfo } from "../../generated/commands";
import {
  ALL_PROJECTS_FILTER_KEY,
  GLOBAL_GROUP_KEY,
  INITIAL_PER_GROUP,
  LOAD_MORE_STEP,
  RECENT_PROJECTS_MAX,
  SEARCH_TIME_FILTER,
} from "./constants";
import { groupDefaultThreads, groupSearchedThreads } from "./searchGrouping";

const ALL_FILTERS = {
  projectKey: ALL_PROJECTS_FILTER_KEY,
  timeFilter: SEARCH_TIME_FILTER.ALL,
};

const WORKSPACES: WorkspaceInfo[] = [
  {
    uuid: "ws-1",
    path: "c:/ws-1",
    name: "项目一",
    created_at: "2026-06-10T10:00:00.000Z",
    last_opened_at: "2026-06-16T10:00:00.000Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: null,
  },
  {
    uuid: "ws-2",
    path: "c:/ws-2",
    name: "项目二",
    created_at: "2026-06-10T10:00:00.000Z",
    last_opened_at: "2026-06-15T10:00:00.000Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: null,
  },
  {
    uuid: "ws-3",
    path: "c:/ws-3",
    name: "项目三",
    created_at: "2026-06-10T10:00:00.000Z",
    last_opened_at: "2026-06-14T10:00:00.000Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: null,
  },
  {
    uuid: "ws-4",
    path: "c:/ws-4",
    name: "项目四",
    created_at: "2026-06-10T10:00:00.000Z",
    last_opened_at: "2026-06-13T10:00:00.000Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: null,
  },
];

function thread(id: string, updatedAt: number, workspaceUuid?: string | null): Thread {
  return {
    id,
    title: id,
    createdAt: updatedAt - 1000,
    updatedAt,
    workspaceUuid,
  };
}

describe("search grouping", () => {
  it("默认分组仅保留最近三个项目（含全局伪项目）", () => {
    const threads: Thread[] = [
      thread("g-1", 300, null),
      thread("w1-1", 400, "ws-1"),
      thread("w2-1", 350, "ws-2"),
      thread("w3-1", 340, "ws-3"),
      thread("w4-1", 330, "ws-4"),
    ];
    const groups = groupDefaultThreads(threads, WORKSPACES, ALL_FILTERS);
    expect(groups.length).toBe(RECENT_PROJECTS_MAX);
    expect(
      groups.some((group) => group.key === GLOBAL_GROUP_KEY) ||
        groups.some((group) => group.key === "ws-1"),
    ).toBe(true);
    expect(groups.some((group) => group.key === "ws-4")).toBe(false);
  });

  it("分组内按更新时间倒序", () => {
    const threads: Thread[] = [
      thread("a", 100, "ws-1"),
      thread("b", 300, "ws-1"),
      thread("c", 200, "ws-1"),
    ];
    const [group] = groupDefaultThreads(threads, WORKSPACES, {
      projectKey: "ws-1",
      timeFilter: SEARCH_TIME_FILTER.ALL,
    });
    expect(group.items.map((item) => item.threadId)).toEqual(["b", "c", "a"]);
  });

  it("搜索结果按项目聚合且保留 snippet", () => {
    const hits: ThreadSearchHit[] = [
      {
        id: "t1",
        title: "标题1",
        created_at: 1,
        updated_at: 200,
        is_pinned: false,
        msg_count: 1,
        token_count: 0,
        summary: null,
        workspace_uuid: "ws-1",
        snippet: "命中片段1",
        matched_field: "content",
        segment_id: "seg-1",
        archived_at: null,
      },
      {
        id: "t2",
        title: "标题2",
        created_at: 1,
        updated_at: 300,
        is_pinned: false,
        msg_count: 1,
        token_count: 0,
        summary: null,
        workspace_uuid: null,
        snippet: "命中片段2",
        matched_field: "title",
        segment_id: null,
        archived_at: null,
      },
    ];
    const groups = groupSearchedThreads(hits, WORKSPACES, ALL_FILTERS);
    expect(groups.length).toBe(2);
    expect(groups[0].items[0].snippet).toBeTruthy();
    expect(groups.find((group) => group.key === "ws-1")?.items[0].segmentId).toBe("seg-1");
  });

  it("项目与时间过滤同时生效", () => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const threads: Thread[] = [
      thread("old", now - 40 * 24 * 60 * 60 * 1000, "ws-1"),
      thread("recent", now - 2 * 24 * 60 * 60 * 1000, "ws-1"),
      thread("other", now - 2 * 24 * 60 * 60 * 1000, "ws-2"),
    ];
    const groups = groupDefaultThreads(
      threads,
      WORKSPACES,
      { projectKey: "ws-1", timeFilter: SEARCH_TIME_FILTER.WEEK },
      now,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((item) => item.threadId)).toEqual(["recent"]);
  });

  it("加载更多策略常量满足 5 + 10", () => {
    expect(INITIAL_PER_GROUP).toBe(5);
    expect(LOAD_MORE_STEP).toBe(10);
  });
});
