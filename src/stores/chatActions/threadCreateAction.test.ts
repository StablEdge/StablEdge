import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
const syncForThread = vi.hoisted(() => vi.fn(async () => undefined));
const trackThreadCreate = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ syncForThread }) },
}));
vi.mock("./threadWorkspaceAction", () => ({ trackThreadCreate }));

import { CMD } from "../../platform/commands";
import type { ChatState } from "../chatState";
import { createThreadId } from "../chatIds";
import type { ChatSet } from "./actionTypes";
import { DEFAULT_THREAD_TITLE, THREAD_TITLE_MAX_LENGTH } from "./threadConstants";
import { createCreateThread } from "./threadCreateAction";

const THREAD_ID_SHAPE = /^thread-[0-9a-f]{32}$/;
const UNIQUE_SAMPLE = 2_000;

function setup() {
  const state = {
    threads: [],
    activeThreadId: "thread-user",
    openTabIds: ["thread-user"],
    segmentsByThread: {},
    renderPagesByThread: {},
    hydratedRevisionByThread: {},
    messageLoadStatusByThread: {},
  } as unknown as ChatState;
  const set: ChatSet = (update) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  return { state, createThread: createCreateThread(set) };
}

function createRequest(): Record<string, unknown> | undefined {
  const call = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.THREAD_CREATE);
  return call?.[1] as Record<string, unknown> | undefined;
}

describe("createThreadId", () => {
  it("形如 thread-<32 位 hex>，满足宿主对 thread_id 的字符集与长度校验", () => {
    const id = createThreadId();
    expect(id).toMatch(THREAD_ID_SHAPE);
    expect(id.length).toBeLessThanOrEqual(128);
  });

  it("同一毫秒里连续生成也不撞号", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const ids = new Set(Array.from({ length: UNIQUE_SAMPLE }, () => createThreadId()));
    vi.restoreAllMocks();
    expect(ids.size).toBe(UNIQUE_SAMPLE);
  });
});

describe("createThread", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue(undefined);
    syncForThread.mockClear();
    trackThreadCreate.mockClear();
  });

  it("默认切到新对话、开标签、按新对话同步工作区（与以前一致）", () => {
    const { state, createThread } = setup();
    const id = createThread("ws-1");
    expect(id).toMatch(THREAD_ID_SHAPE);
    expect(state.activeThreadId).toBe(id);
    expect(state.openTabIds).toEqual(["thread-user", id]);
    expect(syncForThread).toHaveBeenCalledWith("ws-1");
    expect(createRequest()).toMatchObject({
      id,
      title: DEFAULT_THREAD_TITLE,
      workspaceUuid: "ws-1",
    });
    expect(trackThreadCreate).toHaveBeenCalledWith(id, expect.any(Promise));
  });

  it("activate:false 只开标签，不切走当前对话、不同步工作区", () => {
    const { state, createThread } = setup();
    const id = createThread("ws-2", undefined, { activate: false, title: "  插件笔记  " });
    expect(state.activeThreadId).toBe("thread-user");
    expect(state.openTabIds).toEqual(["thread-user", id]);
    expect(syncForThread).not.toHaveBeenCalled();
    expect(state.threads.find((thread) => thread.id === id)?.title).toBe("插件笔记");
    expect(createRequest()).toMatchObject({ id, title: "插件笔记", workspaceUuid: "ws-2" });
    expect(state.segmentsByThread[id]).toEqual([]);
    expect(state.messageLoadStatusByThread[id]).toBe("loaded");
  });

  it("标题截到上限，空白标题回落默认标题", () => {
    const { state, createThread } = setup();
    const longTitle = "长".repeat(THREAD_TITLE_MAX_LENGTH + 5);
    const long = createThread(null, undefined, { title: longTitle });
    const blank = createThread(null, undefined, { title: "   " });
    const titleOf = (id: string) => state.threads.find((thread) => thread.id === id)?.title;
    expect(titleOf(long)).toHaveLength(THREAD_TITLE_MAX_LENGTH);
    expect(titleOf(blank)).toBe(DEFAULT_THREAD_TITLE);
  });

  it("连续新建两条不撞号", () => {
    const { createThread } = setup();
    expect(createThread(null)).not.toBe(createThread(null));
  });
});
