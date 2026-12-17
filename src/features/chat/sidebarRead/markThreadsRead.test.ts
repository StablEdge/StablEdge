import { beforeEach, describe, expect, it } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { hasAttentionAmong, markThreadsRead } from "./markThreadsRead";

beforeEach(() => {
  useChatStore.setState({
    completedUnreadThreadIds: ["a", "b", "x"],
    interruptedThreadIds: ["c", "y"],
  });
});

describe("markThreadsRead", () => {
  it("蓝点、红点都算未读；缺字段按空处理", () => {
    expect(hasAttentionAmong({ completedUnreadThreadIds: ["a"] }, [{ id: "a" }])).toBe(true);
    expect(hasAttentionAmong({ interruptedThreadIds: ["c"] }, [{ id: "c" }])).toBe(true);
    expect(hasAttentionAmong({}, [{ id: "a" }])).toBe(false);
    expect(hasAttentionAmong({ completedUnreadThreadIds: ["a"] }, [{ id: "z" }])).toBe(false);
  });

  it("只清给定对话的蓝点与红点，别的保留", () => {
    markThreadsRead([{ id: "a" }, { id: "c" }, { id: "b" }]);
    const state = useChatStore.getState();
    expect(state.completedUnreadThreadIds).toEqual(["x"]);
    expect(state.interruptedThreadIds).toEqual(["y"]);
  });

  it("空列表不动 store", () => {
    const before = useChatStore.getState().completedUnreadThreadIds;
    markThreadsRead([]);
    expect(useChatStore.getState().completedUnreadThreadIds).toBe(before);
  });
});
