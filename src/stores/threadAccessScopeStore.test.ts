import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getThreadAccessScopeSnapshot: vi.fn(),
  setThreadAccessScope: vi.fn(),
  inheritThreadAccessScope: vi.fn(),
}));
vi.mock("../api/threadAccessScope", () => api);
vi.mock("../platform/log", () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }));

import type {
  ThreadAccessScopeChangedPayload,
  ThreadAccessScopeSnapshot,
} from "../generated/commands";
import { DRAFT_ACTIVATION_KEY } from "../features/plugin-workspace/pluginActivationStore";
import {
  pendingDraftAccessScope,
  threadAccessScopeOverride,
  useThreadAccessScopeStore,
} from "./threadAccessScopeStore";

const snapshot = (over: Partial<ThreadAccessScopeSnapshot> = {}): ThreadAccessScopeSnapshot => ({
  revision: 5,
  entries: [{ conversation_id: "t1", scope: "full" }],
  ...over,
});

const event = (
  over: Partial<ThreadAccessScopeChangedPayload>,
): ThreadAccessScopeChangedPayload => ({
  revision: 6,
  reason: "set",
  conversation_id: "t2",
  scope: "restricted",
  ...over,
});

const store = () => useThreadAccessScopeStore.getState();

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  store().reset();
});

describe("threadAccessScopeStore", () => {
  it("启动拉全量：只有单独设过的对话有条目，其余跟随全局", async () => {
    api.getThreadAccessScopeSnapshot.mockResolvedValue(snapshot());
    await store().ensureLoaded();

    expect(store().loaded).toBe(true);
    expect(store().revision).toBe(5);
    expect(threadAccessScopeOverride(store(), "t1")).toBe("full");
    expect(threadAccessScopeOverride(store(), "other")).toBeNull();
    // 已加载后不再重拉
    await store().ensureLoaded();
    expect(api.getThreadAccessScopeSnapshot).toHaveBeenCalledTimes(1);
  });

  it("拉全量失败（含取令牌时同步抛出）：不抛给调用方，镜像为空即全部跟随全局", async () => {
    api.getThreadAccessScopeSnapshot.mockImplementation(() => {
      throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
    });
    await expect(store().ensureLoaded()).resolves.toBeUndefined();
    expect(store().loaded).toBe(false);
    expect(threadAccessScopeOverride(store(), "t1")).toBeNull();
  });

  it("快照比已收到的事件旧：以事件为准，再拉一次补齐", async () => {
    let release!: (value: ThreadAccessScopeSnapshot) => void;
    api.getThreadAccessScopeSnapshot
      .mockReturnValueOnce(new Promise<ThreadAccessScopeSnapshot>((done) => (release = done)))
      .mockResolvedValueOnce(snapshot({ revision: 8, entries: [] }));
    const loading = store().ensureLoaded();
    await vi.waitFor(() => expect(api.getThreadAccessScopeSnapshot).toHaveBeenCalledTimes(1));
    store().apply(event({ revision: 7 }));
    release(snapshot({ revision: 5 }));
    await loading;

    expect(api.getThreadAccessScopeSnapshot).toHaveBeenCalledTimes(2);
    expect(store().revision).toBe(8);
    expect(store().entries).toEqual({});
  });

  it("按事件增删条目；旧事件忽略；跳号返回 false 让调用方重拉", () => {
    store().replace(snapshot());

    expect(store().apply(event({}))).toBe(true);
    expect(store().entries).toEqual({ t1: "full", t2: "restricted" });

    // 回到跟随全局、删对话：条目去掉
    expect(store().apply(event({ revision: 7, conversation_id: "t1", scope: null }))).toBe(true);
    expect(store().entries).toEqual({ t2: "restricted" });

    // 旧事件不回退
    expect(store().apply(event({ revision: 3, conversation_id: "t9", scope: "full" }))).toBe(true);
    expect(store().entries).toEqual({ t2: "restricted" });
    expect(store().revision).toBe(7);

    // 跳号
    expect(store().apply(event({ revision: 10, reason: "thread_deleted", scope: null }))).toBe(
      false,
    );
    expect(store().revision).toBe(10);
  });

  it("草稿的选择只留内存，变成对话时挂到新 id，首发前写入宿主", async () => {
    expect(store().chooseLocal(DRAFT_ACTIVATION_KEY, "full")).toBe(true);
    expect(threadAccessScopeOverride(store(), DRAFT_ACTIVATION_KEY)).toBe("full");
    expect(api.setThreadAccessScope).not.toHaveBeenCalled();

    store().moveDraftTo("new1");
    expect(store().draftScope).toBeNull();
    expect(threadAccessScopeOverride(store(), "new1")).toBe("full");
    // 别的对话不受影响
    expect(threadAccessScopeOverride(store(), "t1")).toBeNull();

    api.setThreadAccessScope.mockResolvedValue({ scope: "full", source: "thread", revision: 1 });
    await pendingDraftAccessScope("new1");
    expect(api.setThreadAccessScope).toHaveBeenCalledWith("new1", "full");
    expect(store().pendingByThread).toEqual({});
    expect(pendingDraftAccessScope("new1")).toBeNull();
  });

  it("草稿没选过（跟随全局）：变成对话时什么都不挂，首发不等", () => {
    store().moveDraftTo("new1");
    expect(store().pendingByThread).toEqual({});
    expect(pendingDraftAccessScope("new1")).toBeNull();
  });

  it("首发前写入失败：抛给调用方中止发送，选择保留", async () => {
    store().chooseLocal(DRAFT_ACTIVATION_KEY, "restricted");
    store().moveDraftTo("new1");
    api.setThreadAccessScope.mockRejectedValue(new Error("host down"));

    await expect(pendingDraftAccessScope("new1")).rejects.toThrow("host down");
    expect(store().pendingByThread).toEqual({ new1: "restricted" });
  });

  it("还挂着草稿选择的对话再改：就地改内存；已落到宿主的对话交给调用方走命令", () => {
    store().chooseLocal(DRAFT_ACTIVATION_KEY, "full");
    store().moveDraftTo("new1");

    expect(store().chooseLocal("new1", "restricted")).toBe(true);
    expect(store().pendingByThread).toEqual({ new1: "restricted" });
    // 选回跟随全局：没有要写的了
    expect(store().chooseLocal("new1", null)).toBe(true);
    expect(store().pendingByThread).toEqual({});

    expect(store().chooseLocal("t1", "full")).toBe(false);
    expect(store().pendingByThread).toEqual({});
  });

  it("换账号 reset：条目、草稿和待写入的选择一并清掉", () => {
    store().replace(snapshot());
    store().chooseLocal(DRAFT_ACTIVATION_KEY, "full");
    store().moveDraftTo("new1");
    store().chooseLocal(DRAFT_ACTIVATION_KEY, "full");

    store().reset();
    expect(store().revision).toBe(0);
    expect(store().loaded).toBe(false);
    expect(store().entries).toEqual({});
    expect(store().draftScope).toBeNull();
    expect(store().pendingByThread).toEqual({});
  });
});
