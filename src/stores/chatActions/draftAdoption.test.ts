import { beforeEach, describe, expect, it, vi } from "vitest";

const setThreadSafety = vi.hoisted(() => vi.fn());
const setThreadAccessScope = vi.hoisted(() => vi.fn());
const adoptDraft = vi.hoisted(() => vi.fn());

vi.mock("../../api/threadSafety", () => ({
  setThreadSafety,
  getThreadSafetySnapshot: vi.fn(),
  importThreadSafety: vi.fn(),
}));
vi.mock("../../api/threadAccessScope", () => ({
  setThreadAccessScope,
  getThreadAccessScopeSnapshot: vi.fn(),
  inheritThreadAccessScope: vi.fn(),
}));
vi.mock("../../features/plugin-workspace/pluginActivationStore", () => ({
  DRAFT_ACTIVATION_KEY: "__draft__",
  usePluginActivationStore: { getState: () => ({ adoptDraft }) },
}));

import { DRAFT_THREAD_MODE_KEY } from "../chatState";
import { useThreadAccessScopeStore } from "../threadAccessScopeStore";
import { useThreadSafetyStore } from "../threadSafetyStore";
import { adoptDraftInto, draftThreadPatch, pendingNewThreadReady } from "./draftAdoption";
import { trackThreadCreate } from "./threadWorkspaceAction";

beforeEach(() => {
  useThreadSafetyStore.getState().reset();
  setThreadSafety.mockReset().mockResolvedValue({ level: "auto_allow" });
  useThreadAccessScopeStore.getState().reset();
  setThreadAccessScope.mockReset().mockResolvedValue({ scope: "full" });
  adoptDraft.mockReset();
});

describe("adoptDraftInto", () => {
  it("草稿的插件与安全档都挂到新对话", () => {
    useThreadSafetyStore.getState().setDraftLevel("auto_allow");
    adoptDraftInto("new1");
    expect(adoptDraft).toHaveBeenCalledWith("new1");
    expect(useThreadSafetyStore.getState().pendingByThread).toEqual({ new1: "auto_allow" });
    expect(useThreadSafetyStore.getState().draftLevel).toBeNull();
  });

  it("草稿上选的文件访问范围也挂到新对话", () => {
    useThreadAccessScopeStore.getState().chooseLocal("__draft__", "full");
    adoptDraftInto("new1");
    expect(useThreadAccessScopeStore.getState().pendingByThread).toEqual({ new1: "full" });
    expect(useThreadAccessScopeStore.getState().draftScope).toBeNull();
  });
});

describe("draftThreadPatch", () => {
  it("草稿上选的档位进新对话并记为用户显式选的，草稿自己的清掉；草稿选定的项目用掉后清空", () => {
    const patch = draftThreadPatch(
      {
        modeByThread: { [DRAFT_THREAD_MODE_KEY]: "agent", t1: "chat" },
        explicitModeByThread: { [DRAFT_THREAD_MODE_KEY]: true, t1: true },
      },
      "new1",
    );

    expect(patch).toEqual({
      draftWorkspaceUuid: null,
      modeByThread: { t1: "chat", new1: "agent" },
      explicitModeByThread: { t1: true, new1: true },
    });
  });

  it("草稿上没选过档位：只清项目，不动档位表", () => {
    const patch = draftThreadPatch(
      { modeByThread: { t1: "chat" }, explicitModeByThread: { t1: true } },
      "new1",
    );

    expect(patch).toEqual({ draftWorkspaceUuid: null });
  });
});

describe("pendingNewThreadReady", () => {
  it("没有在途写入时返回 undefined，发送保持同步", () => {
    expect(pendingNewThreadReady("t1")).toBeUndefined();
  });

  it("先等对话落库，落库后再等草稿安全档写入宿主", async () => {
    useThreadSafetyStore.getState().setDraftLevel("auto_allow");
    adoptDraftInto("new2");
    let resolve!: () => void;
    trackThreadCreate("new2", new Promise<void>((done) => (resolve = done)));

    const created = pendingNewThreadReady("new2");
    expect(created).toBeDefined();
    expect(setThreadSafety).not.toHaveBeenCalled();
    resolve();
    await created;

    await pendingNewThreadReady("new2");
    expect(setThreadSafety).toHaveBeenCalledWith("new2", "auto_allow");
    expect(pendingNewThreadReady("new2")).toBeUndefined();
  });

  it("安全档写入失败时 reject，选择保留", async () => {
    setThreadSafety.mockRejectedValueOnce(new Error("host down"));
    useThreadSafetyStore.getState().setDraftLevel("auto_allow");
    adoptDraftInto("new3");
    await expect(pendingNewThreadReady("new3")).rejects.toThrow("host down");
    expect(useThreadSafetyStore.getState().pendingByThread).toEqual({ new3: "auto_allow" });
  });

  it("安全档写完再等草稿上选的文件访问范围写入宿主，一次只等一个", async () => {
    useThreadSafetyStore.getState().setDraftLevel("auto_allow");
    useThreadAccessScopeStore.getState().chooseLocal("__draft__", "full");
    adoptDraftInto("new4");

    await pendingNewThreadReady("new4");
    expect(setThreadSafety).toHaveBeenCalledWith("new4", "auto_allow");
    expect(setThreadAccessScope).not.toHaveBeenCalled();

    await pendingNewThreadReady("new4");
    expect(setThreadAccessScope).toHaveBeenCalledWith("new4", "full");
    expect(pendingNewThreadReady("new4")).toBeUndefined();
  });

  it("访问范围写入失败时 reject（调用方据此拒发），选择保留", async () => {
    setThreadAccessScope.mockRejectedValueOnce(new Error("host down"));
    useThreadAccessScopeStore.getState().chooseLocal("__draft__", "restricted");
    adoptDraftInto("new5");
    await expect(pendingNewThreadReady("new5")).rejects.toThrow("host down");
    expect(useThreadAccessScopeStore.getState().pendingByThread).toEqual({ new5: "restricted" });
  });
});
