import { describe, expect, it } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { pickActiveAfterDelete } from "./threadList";

function thread(id: string, workspaceUuid: string | null = null): Thread {
  return { id, title: id, createdAt: 1, updatedAt: 1, workspaceUuid };
}

/** 删除当前对话后的改选（0090）：只落在同组相邻处，同组没有就不选中。 */
describe("pickActiveAfterDelete", () => {
  const threads = [
    thread("g1"),
    thread("a1", "ws-a"),
    thread("a2", "ws-a"),
    thread("a3", "ws-a"),
    thread("b1", "ws-b"),
  ];

  it("删的不是当前对话：保持原选中", () => {
    expect(pickActiveAfterDelete({ threads, openTabIds: [], activeThreadId: "a1" }, "a2")).toBe(
      "a1",
    );
  });

  it("优先同组仍打开的相邻标签（先右后左），跳过别组的标签", () => {
    const state = { threads, openTabIds: ["g1", "a1", "a2", "b1", "a3"], activeThreadId: "a2" };
    expect(pickActiveAfterDelete(state, "a2")).toBe("a3");
    const last = { threads, openTabIds: ["a1", "g1", "a3"], activeThreadId: "a3" };
    expect(pickActiveAfterDelete(last, "a3")).toBe("a1");
  });

  it("同组没有打开的标签：落到侧栏里同组的下一条，最后一条则落到上一条", () => {
    expect(
      pickActiveAfterDelete({ threads, openTabIds: ["g1", "b1"], activeThreadId: "a2" }, "a2"),
    ).toBe("a3");
    expect(pickActiveAfterDelete({ threads, openTabIds: [], activeThreadId: "a3" }, "a3")).toBe(
      "a2",
    );
  });

  it("同组只剩它自己：不选中，也不跨组跳到全局或别的项目", () => {
    expect(
      pickActiveAfterDelete({ threads, openTabIds: ["g1", "a1"], activeThreadId: "b1" }, "b1"),
    ).toBeNull();
    expect(
      pickActiveAfterDelete({ threads, openTabIds: ["a1", "b1"], activeThreadId: "g1" }, "g1"),
    ).toBeNull();
  });
});
