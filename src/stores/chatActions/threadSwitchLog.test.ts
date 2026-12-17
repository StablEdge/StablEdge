import { beforeEach, describe, expect, it, vi } from "vitest";

const hostTrace = vi.fn();
vi.mock("../../platform/log", () => ({
  logger: { hostTrace: (...args: unknown[]) => hostTrace(...args) },
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));

import type { ChatState } from "../chatState";
import {
  groupFocusDetail,
  pickBootActiveId,
  THREAD_SWITCH_LOG_PREFIX,
  THREAD_SWITCH_REASON,
  traceUnattributedActiveChange,
  withGroupFocusLog,
  withThreadSwitchLog,
} from "./threadSwitchLog";

const SECRET_TITLE = "机密标题-不应出现在日志";

function setup() {
  const state = {
    activeThreadId: "thread-a" as string | null,
    openTabIds: ["thread-a", "thread-b"],
    focusedChatGroupId: "g1",
    chatGroups: [{ id: "g1" }, { id: "g2" }],
    threads: [{ id: "thread-a", title: SECRET_TITLE, workspaceUuid: "D:/proj" }],
  };
  const get = () => state as unknown as ChatState;
  const slice = {
    switchThread: vi.fn((id: string) => {
      state.activeThreadId = id;
    }),
    createThread: vi.fn(() => {
      state.activeThreadId = "thread-new";
      return "thread-new";
    }),
    closeTab: vi.fn(() => {
      state.activeThreadId = "thread-b";
    }),
    deleteThread: vi.fn(async () => {}),
    focusChatGroup: vi.fn(() => {
      state.focusedChatGroupId = "g2";
      state.activeThreadId = "thread-c";
    }),
  };
  const fake = slice as unknown as ChatState;
  return {
    state,
    slice,
    wrapped: withThreadSwitchLog(fake, get),
    focusLogged: withGroupFocusLog(fake, get),
  };
}

function lastFields(): Record<string, unknown> {
  const [level, prefix, fields] = hostTrace.mock.calls.at(-1) ?? [];
  expect(level).toBe("info");
  expect(prefix).toBe(THREAD_SWITCH_LOG_PREFIX);
  return fields as Record<string, unknown>;
}

describe("threadSwitchLog", () => {
  beforeEach(() => hostTrace.mockClear());

  it("switchThread 以 [thread-switch] 前缀记 from / to / reason / split，不含标题与项目路径", () => {
    const { slice, wrapped } = setup();
    wrapped.switchThread("thread-b", THREAD_SWITCH_REASON.SIDEBAR);
    expect(slice.switchThread).toHaveBeenCalledWith("thread-b", "sidebar");
    expect(lastFields()).toEqual({
      entry: "switch",
      reason: "sidebar",
      from: "thread-a",
      to: "thread-b",
      split: true,
    });
    const line = JSON.stringify(hostTrace.mock.calls);
    expect(line).not.toContain(SECRET_TITLE);
    expect(line).not.toContain("D:/proj");
  });

  it("createThread 透传返回值，to 是新对话；没传来源时记 unknown 并附调用方", () => {
    const { slice, wrapped } = setup();
    expect(wrapped.createThread("ws-1")).toBe("thread-new");
    expect(slice.createThread).toHaveBeenCalledWith("ws-1", undefined, undefined);
    const fields = lastFields();
    expect(fields).toMatchObject({
      entry: "create",
      reason: "unknown",
      from: "thread-a",
      to: "thread-new",
    });
    expect(fields).toHaveProperty("caller");
    expect(JSON.stringify(fields)).not.toContain(SECRET_TITLE);
  });

  it("createThread 原样透传第三个参数（只开标签、不切走）", () => {
    const { slice, wrapped } = setup();
    const options = { activate: false, title: "插件对话" };
    wrapped.createThread("ws-1", undefined, options);
    expect(slice.createThread).toHaveBeenCalledWith("ws-1", undefined, options);
  });

  it("关闭标签、删除对话记 active 去向；动作抛错时照样抛出", async () => {
    const { slice, wrapped } = setup();
    wrapped.closeTab("thread-a");
    expect(lastFields()).toMatchObject({
      entry: "close-tab",
      target: "thread-a",
      to: "thread-b",
      fallback: "adjacent_tab",
    });
    await wrapped.deleteThread("thread-x");
    expect(lastFields()).toMatchObject({ entry: "delete", target: "thread-x", fallback: "kept" });

    slice.switchThread.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(() => wrapped.switchThread("thread-x")).toThrow("boom");
    expect(lastFields()).toMatchObject({ entry: "switch", to: "thread-x" });
  });

  it("换栏记来源与事件补充字段；点的是当前栏时不记", () => {
    const { focusLogged } = setup();
    focusLogged.focusChatGroup("g2", THREAD_SWITCH_REASON.GROUP_DOM_FOCUS, {
      targetInGroup: false,
      relatedTargetNull: true,
    });
    expect(lastFields()).toMatchObject({
      entry: "group-focus",
      reason: "group-focus-event",
      to: "thread-c",
      targetInGroup: false,
      relatedTargetNull: true,
    });
    hostTrace.mockClear();
    focusLogged.focusChatGroup("g2", THREAD_SWITCH_REASON.GROUP_POINTER_DOWN);
    expect(hostTrace).not.toHaveBeenCalled();
  });

  it("groupFocusDetail 区分本栏内目标与 portal 冒泡，focus 事件带 relatedTarget 是否为空", () => {
    const inner = {} as EventTarget;
    const portal = {} as EventTarget;
    const pane = { contains: (node: unknown) => node === inner } as unknown as EventTarget;
    expect(groupFocusDetail({ currentTarget: pane, target: inner })).toEqual({
      targetInGroup: true,
    });
    expect(groupFocusDetail({ currentTarget: pane, target: portal, relatedTarget: null })).toEqual({
      targetInGroup: false,
      relatedTargetNull: true,
    });
  });

  it("启动选对话与原三元式同值，并记来源与是否主窗口", () => {
    expect(pickBootActiveId({ activeThreadId: "thread-r" }, "thread-b")).toBe("thread-r");
    expect(lastFields()).toMatchObject({
      entry: "boot",
      source: "restoredTabs",
      to: "thread-r",
      mainWindow: true,
    });
    expect(pickBootActiveId(null, "thread-b")).toBe("thread-b");
    expect(lastFields()).toMatchObject({ source: "pickBootThread", to: "thread-b" });
  });

  it("兜底：只在 active 变化且不在已包入口内时记 unattributed", () => {
    const prev = { activeThreadId: "a", chatGroups: [] } as unknown as ChatState;
    traceUnattributedActiveChange(prev, prev);
    expect(hostTrace).not.toHaveBeenCalled();
    const next = { activeThreadId: "b", chatGroups: [] } as unknown as ChatState;
    traceUnattributedActiveChange(next, prev);
    expect(lastFields()).toMatchObject({ entry: "unattributed", from: "a", to: "b", split: false });

    hostTrace.mockClear();
    const { slice, wrapped, state } = setup();
    slice.switchThread.mockImplementationOnce((id: string) => {
      const before = { ...state } as unknown as ChatState;
      state.activeThreadId = id;
      traceUnattributedActiveChange(state as unknown as ChatState, before);
    });
    wrapped.switchThread("thread-b", THREAD_SWITCH_REASON.TAB);
    expect(hostTrace.mock.calls.map((call) => (call[2] as { entry: string }).entry)).toEqual([
      "switch",
    ]);
  });
});
