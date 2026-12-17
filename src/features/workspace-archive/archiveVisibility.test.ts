import { describe, expect, it } from "vitest";
import { isThreadArchived, sidebarArchiveView } from "./archiveVisibility";

const ws = (uuid: string, archived = false) => ({
  uuid,
  archived_at: archived ? "2026-11-25T12:00:00Z" : null,
});
const thread = (id: string, workspaceUuid: string | null, archived = false) => ({
  id,
  workspaceUuid,
  archivedAt: archived ? 1_764_000_000_000 : null,
});

describe("archiveVisibility", () => {
  it("对话缺 archivedAt 按未归档处理（toThread 只在已归档时带这个字段）", () => {
    expect(isThreadArchived({ id: "t" })).toBe(false);
  });

  it("没有任何归档时原样返回入参数组（下游 memo 不失效）", () => {
    const workspaces = [ws("a"), ws("b")];
    const threads = [thread("t1", "a"), thread("t2", null)];
    const view = sidebarArchiveView(workspaces, threads, "t1");
    expect(view.workspaces).toBe(workspaces);
    expect(view.threads).toBe(threads);
    expect(view.keptWorkspaceUuid).toBeNull();
    expect(view.archivedProjectCount).toBe(0);
  });

  it("已归档项目及其对话收起，入口计数不含暂留的", () => {
    const view = sidebarArchiveView(
      [ws("a"), ws("b", true), ws("c", true)],
      [thread("t1", "a"), thread("t2", "b"), thread("t3", "c")],
      "t1",
    );
    expect(view.workspaces.map((w) => w.uuid)).toEqual(["a"]);
    expect(view.threads.map((t) => t.id)).toEqual(["t1"]);
    expect(view.keptWorkspaceUuid).toBeNull();
    expect(view.archivedProjectCount).toBe(2);
  });

  it("当前对话所在的已归档项目暂留，切走后隐藏", () => {
    const workspaces = [ws("a"), ws("b", true)];
    const threads = [thread("t1", "a"), thread("t2", "b"), thread("t3", "b")];
    const kept = sidebarArchiveView(workspaces, threads, "t2");
    expect(kept.workspaces.map((w) => w.uuid)).toEqual(["a", "b"]);
    expect(kept.threads.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);
    expect(kept.keptWorkspaceUuid).toBe("b");
    expect(kept.archivedProjectCount).toBe(0);

    const left = sidebarArchiveView(workspaces, threads, "t1");
    expect(left.workspaces.map((w) => w.uuid)).toEqual(["a"]);
    expect(left.keptWorkspaceUuid).toBeNull();
    expect(left.archivedProjectCount).toBe(1);
  });

  it("已归档对话不显示；当前打开的那条（如从搜索打开）暂留", () => {
    const threads = [thread("t1", "a"), thread("t2", "a", true), thread("t3", null, true)];
    const view = sidebarArchiveView([ws("a")], threads, "t3");
    expect(view.threads.map((t) => t.id)).toEqual(["t1", "t3"]);
    expect(view.keptWorkspaceUuid).toBeNull();
  });
});
