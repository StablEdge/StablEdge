// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT } from "../../platform/events";
import { handleBranchesChanged, useSandboxBranchesChangedRefresh } from "./subagentBranchEvents";
import { useSubagentBranchStore } from "./subagentBranchStore";

const listenMock = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: { thread_id: string } }) => void),
  unlisten: vi.fn(),
}));

vi.mock("../../platform/listen", () => ({
  // 其它模块（如主题）导入时也会订阅；只截获本测试关心的事件。
  listenHostEvent: vi.fn(async (event: string, handler: typeof listenMock.handler) => {
    if (event !== "sandbox_branches_changed") return () => {};
    listenMock.handler = handler;
    return listenMock.unlisten;
  }),
}));

import { listenHostEvent } from "../../platform/listen";

const scheduleRefresh = vi.fn();
const original = useSubagentBranchStore.getState();

beforeEach(() => {
  scheduleRefresh.mockClear();
  listenMock.handler = null;
  listenMock.unlisten.mockClear();
  useSubagentBranchStore.setState({ branchesByThread: { "t-loaded": [] }, scheduleRefresh });
});

afterEach(() => {
  useSubagentBranchStore.setState({
    branchesByThread: {},
    scheduleRefresh: original.scheduleRefresh,
  });
});

describe("sandbox_branches_changed 刷新", () => {
  it("只刷新本窗口加载过分支列表的对话", () => {
    expect(handleBranchesChanged({ thread_id: "t-loaded" })).toBe(true);
    expect(scheduleRefresh).toHaveBeenCalledWith("t-loaded");
    scheduleRefresh.mockClear();
    expect(handleBranchesChanged({ thread_id: "t-other" })).toBe(false);
    expect(scheduleRefresh).not.toHaveBeenCalled();
  });

  it("hook 订阅 EVENT.HOST.SANDBOX_BRANCHES_CHANGED，卸载时退订", async () => {
    const { unmount } = renderHook(() => useSandboxBranchesChangedRefresh());
    await vi.waitFor(() => expect(listenMock.handler).not.toBeNull());
    expect(EVENT.HOST.SANDBOX_BRANCHES_CHANGED).toBe("sandbox_branches_changed");
    const names = vi.mocked(listenHostEvent).mock.calls.map((call) => call[0]);
    expect(names).toContain(EVENT.HOST.SANDBOX_BRANCHES_CHANGED);
    listenMock.handler?.({ payload: { thread_id: "t-loaded" } });
    expect(scheduleRefresh).toHaveBeenCalledWith("t-loaded");
    unmount();
    expect(listenMock.unlisten).toHaveBeenCalledTimes(1);
  });
});
