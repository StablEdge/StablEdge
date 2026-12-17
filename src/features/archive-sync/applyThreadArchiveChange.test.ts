import { describe, expect, it } from "vitest";
import type { Thread } from "../../entities/chat/coreTypes";
import { applyThreadArchiveChange } from "./useArchiveEventsSync";

function thread(id: string, archivedAt?: number | null): Thread {
  return { id, title: id, createdAt: 1, updatedAt: 1, ...(archivedAt ? { archivedAt } : {}) };
}

describe("applyThreadArchiveChange", () => {
  it("归档只改命中对话的 archivedAt，其余对象保持同一引用", () => {
    const other = thread("b");
    const next = applyThreadArchiveChange([thread("a"), other], {
      thread_ids: ["a"],
      kind: "archived",
      archived_at: 42,
    });
    expect(next[0].archivedAt).toBe(42);
    expect(next[1]).toBe(other);
  });

  it("恢复把 archivedAt 写成 null", () => {
    const next = applyThreadArchiveChange([thread("a", 42)], {
      thread_ids: ["a"],
      kind: "restored",
      archived_at: null,
    });
    expect(next[0].archivedAt).toBeNull();
  });

  it("彻底删除从列表移除", () => {
    const next = applyThreadArchiveChange([thread("a", 42), thread("b")], {
      thread_ids: ["a"],
      kind: "purged",
      archived_at: null,
    });
    expect(next.map((t) => t.id)).toEqual(["b"]);
  });

  it("没有命中时返回原数组", () => {
    const threads = [thread("a")];
    const next = applyThreadArchiveChange(threads, {
      thread_ids: ["x"],
      kind: "archived",
      archived_at: 1,
    });
    expect(next).toBe(threads);
  });
});
