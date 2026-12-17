import { describe, expect, it } from "vitest";
import type { Thread } from "../../../../entities/chat/coreTypes";
import { buildArchivedThreads, restoreStillHidden } from "./archivedThreadsModel";
import { runningThreadIdsOf } from "./projectsApi";
import { CommandError, type SerializableErrorShape } from "../../../../platform/invoke";
import {
  buildProjectList,
  formatShortDate,
  isProjectArchived,
  type ProjectEntry,
} from "./projectsModel";

function project(uuid: string, overrides: Partial<ProjectEntry> = {}): ProjectEntry {
  return {
    uuid,
    name: uuid,
    path: `D:\\code\\${uuid}`,
    kind: "local",
    last_opened_at: "2026-11-01T00:00:00Z",
    archived_at: null,
    ...overrides,
  };
}

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return { id, title: id, createdAt: 0, updatedAt: 0, ...overrides };
}

describe("buildProjectList", () => {
  const projects = [
    project("alpha", { last_opened_at: "2026-11-20T00:00:00Z" }),
    project("beta", { last_opened_at: "2026-11-24T00:00:00Z", path: "/srv/Beta-Repo" }),
    project("old", { archived_at: "2026-10-01T00:00:00Z" }),
    project("recent", { archived_at: "2026-11-25T00:00:00Z" }),
  ];
  const threads = [
    thread("t1", { workspaceUuid: "alpha" }),
    thread("t2", { workspaceUuid: "alpha", archivedAt: 1 }),
    thread("t3", { workspaceUuid: "old" }),
    thread("t4"),
  ];

  it("已归档按归档时间倒序，使用中按最近使用倒序；对话数含已归档对话", () => {
    const model = buildProjectList(projects, threads, "all", "");
    expect(model.archived.map((row) => row.project.uuid)).toEqual(["recent", "old"]);
    expect(model.active.map((row) => row.project.uuid)).toEqual(["beta", "alpha"]);
    expect(model.active.find((row) => row.project.uuid === "alpha")?.threadCount).toBe(2);
    expect(model.archived.find((row) => row.project.uuid === "old")?.threadCount).toBe(1);
    expect(model.counts).toEqual({ all: 4, active: 2, archived: 2 });
  });

  it("筛选只留一节，计数不变", () => {
    expect(buildProjectList(projects, threads, "archived", "").active).toEqual([]);
    const active = buildProjectList(projects, threads, "active", "");
    expect(active.archived).toEqual([]);
    expect(active.counts).toEqual({ all: 4, active: 2, archived: 2 });
  });

  it("搜索同时匹配名称和路径，不分大小写；计数不受搜索影响", () => {
    const byPath = buildProjectList(projects, threads, "all", "  beta-REPO ");
    expect(byPath.active.map((row) => row.project.uuid)).toEqual(["beta"]);
    expect(byPath.archived).toEqual([]);
    expect(byPath.counts.all).toBe(4);
    expect(buildProjectList(projects, threads, "all", "OLD").archived).toHaveLength(1);
  });

  it("isProjectArchived：archived_at 为 null 即未归档", () => {
    expect(isProjectArchived({ archived_at: null })).toBe(false);
    expect(isProjectArchived({ archived_at: "2026-11-25T00:00:00Z" })).toBe(true);
  });
});

describe("formatShortDate", () => {
  const now = new Date(2026, 10, 25);
  it("今年写 MM-DD，往年写 YYYY-MM-DD，空值和坏值给空串", () => {
    expect(formatShortDate(new Date(2026, 2, 5).getTime(), now)).toBe("03-05");
    expect(formatShortDate(new Date(2025, 11, 31).toISOString(), now)).toBe("2025-12-31");
    expect(formatShortDate(null, now)).toBe("");
    expect(formatShortDate("", now)).toBe("");
    expect(formatShortDate("not a date", now)).toBe("");
  });
});

describe("buildArchivedThreads", () => {
  const projects = [
    project("p1", { name: "Alpha" }),
    project("p2", { name: "Shelved", archived_at: "2026-11-01T00:00:00Z" }),
  ];
  const threads = [
    thread("a", { title: "写周报", archivedAt: 100, workspaceUuid: "p1" }),
    thread("b", { title: "修 bug", archivedAt: 300, workspaceUuid: "p2" }),
    thread("c", { title: "全局对话", archivedAt: 200 }),
    thread("d", { title: "没归档", workspaceUuid: "p1" }),
    thread("e", { title: "项目已删", archivedAt: 50, workspaceUuid: "gone" }),
  ];

  it("只列 archivedAt 有值的对话，按归档时间倒序，找不到项目时 project 为 null", () => {
    const rows = buildArchivedThreads(threads, projects, "");
    expect(rows.map((row) => row.thread.id)).toEqual(["b", "c", "a", "e"]);
    expect(rows.find((row) => row.thread.id === "c")?.project).toBeNull();
    expect(rows.find((row) => row.thread.id === "e")?.project).toBeNull();
  });

  it("搜索匹配标题或项目名", () => {
    expect(buildArchivedThreads(threads, projects, "alpha").map((r) => r.thread.id)).toEqual(["a"]);
    expect(buildArchivedThreads(threads, projects, "BUG").map((r) => r.thread.id)).toEqual(["b"]);
  });

  it("所属项目也归档时，恢复后仍看不到", () => {
    const rows = buildArchivedThreads(threads, projects, "");
    expect(restoreStillHidden(rows.find((row) => row.thread.id === "b")!)).toBe(true);
    expect(restoreStillHidden(rows.find((row) => row.thread.id === "a")!)).toBe(false);
    expect(restoreStillHidden(rows.find((row) => row.thread.id === "c")!)).toBe(false);
  });
});

describe("runningThreadIdsOf", () => {
  // details 里的 runningThreadIds 由 A 补进 SerializableErrorDetails；这里连异常形状一起测。
  const error = (code: string, details?: unknown) =>
    new CommandError({
      code,
      message: code,
      retryable: false,
      details: details as SerializableErrorShape["details"],
    });

  it("只认 ARCHIVE_THREAD_RUNNING，读 details.runningThreadIds 并丢掉非字符串", () => {
    expect(
      runningThreadIdsOf(error("ARCHIVE_THREAD_RUNNING", { runningThreadIds: ["t1", 2, "t3"] })),
    ).toEqual(["t1", "t3"]);
    expect(runningThreadIdsOf(error("ARCHIVE_THREAD_RUNNING"))).toEqual([]);
    expect(runningThreadIdsOf(error("ARCHIVE_TARGET_NOT_FOUND"))).toBeNull();
    expect(runningThreadIdsOf(new Error("boom"))).toBeNull();
  });
});
