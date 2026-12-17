// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../platform/invoke", () => ({ invokeCmd }));
vi.mock("../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));
vi.mock("../platform/log", () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }));

import type { ThreadSafetyChangedPayload, ThreadSafetySnapshot } from "../generated/commands";
import { DRAFT_ACTIVATION_KEY } from "../features/plugin-workspace/pluginActivationStore";
import { PERSIST_KEY } from "../platform/storage";
import { scopedPersistStorage } from "../platform/scopedStorage";
import {
  legacyEntries,
  pendingDraftSafety,
  threadSafetyLevel,
  threadSafetySource,
  useThreadSafetyStore,
} from "./threadSafetyStore";

const snapshot = (over: Partial<ThreadSafetySnapshot> = {}): ThreadSafetySnapshot => ({
  revision: 5,
  global_level: "confirm",
  entries: [
    {
      conversation_id: "t1",
      level: "auto_allow",
      source: "mobile",
      expires_at: 99,
      device_name: "iPhone",
    },
  ],
  ...over,
});

const event = (over: Partial<ThreadSafetyChangedPayload>): ThreadSafetyChangedPayload => ({
  revision: 6,
  initiator: "desktop",
  reason: "set",
  global_level: "confirm",
  conversation_id: "t2",
  level: "auto_allow",
  source: "desktop",
  expires_at: null,
  device_id: null,
  device_name: null,
  ...over,
});

const store = () => useThreadSafetyStore.getState();

beforeEach(() => {
  invokeCmd.mockReset();
  store().reset();
  localStorage.clear();
});

describe("镜像", () => {
  it("snapshot 整份替换，没有条目的对话跟随全局", () => {
    store().replace(snapshot());
    expect(threadSafetyLevel(store(), "t1")).toBe("auto_allow");
    expect(threadSafetySource(store(), "t1")).toBe("mobile");
    expect(threadSafetyLevel(store(), "other")).toBe("confirm");
    expect(threadSafetySource(store(), "other")).toBe("global");
  });

  it("连续事件逐条应用；行被删除时回到跟随全局", () => {
    store().replace(snapshot());
    expect(store().apply(event({}))).toBe(true);
    expect(store().entries.t2?.source).toBe("desktop");
    expect(
      store().apply(
        event({ revision: 7, conversation_id: "t1", level: "confirm", source: "global" }),
      ),
    ).toBe(true);
    expect(store().entries.t1).toBeUndefined();
    expect(store().revision).toBe(7);
  });

  it("重复或过期的事件丢弃", () => {
    store().replace(snapshot());
    expect(store().apply(event({ revision: 5, conversation_id: "t9" }))).toBe(true);
    expect(store().entries.t9).toBeUndefined();
  });

  it("跳号返回 false（调用方重拉全量），imported 也要求对账", () => {
    store().replace(snapshot());
    expect(store().apply(event({ revision: 8 }))).toBe(false);
    expect(store().revision).toBe(8);
    expect(
      store().apply(
        event({
          revision: 9,
          reason: "imported",
          conversation_id: null,
          level: null,
          source: null,
        }),
      ),
    ).toBe(false);
  });

  it("global_changed 只改全局默认，显式档不变", () => {
    store().replace(snapshot({ global_level: "auto_allow" }));
    store().apply(
      event({
        revision: 6,
        reason: "global_changed",
        global_level: "confirm",
        conversation_id: null,
        level: null,
        source: null,
      }),
    );
    expect(store().globalLevel).toBe("confirm");
    expect(store().entries.t1?.level).toBe("auto_allow");
  });

  it("不持久化：镜像变化不写 localStorage", () => {
    store().replace(snapshot());
    store().apply(event({}));
    expect(localStorage.length).toBe(0);
  });
});

describe("草稿", () => {
  it("草稿选择只在内存，新对话首发前写入宿主，成功后清掉", async () => {
    store().replace(snapshot());
    store().setDraftLevel("auto_allow");
    expect(threadSafetyLevel(store(), DRAFT_ACTIVATION_KEY)).toBe("auto_allow");
    store().moveDraftTo("new1");
    expect(store().draftLevel).toBeNull();
    expect(threadSafetyLevel(store(), "new1")).toBe("auto_allow");
    invokeCmd.mockResolvedValue({ level: "auto_allow" });
    await pendingDraftSafety("new1");
    expect(invokeCmd).toHaveBeenCalledWith("thread_safety_set", {
      threadId: "new1",
      level: "auto_allow",
      scopeToken: "scope",
    });
    expect(pendingDraftSafety("new1")).toBeNull();
  });

  it("写入失败时保留待写入并抛出，由发送方中止", async () => {
    store().setDraftLevel("auto_allow");
    store().moveDraftTo("new1");
    invokeCmd.mockRejectedValue({ code: "THREAD_SAFETY_STORAGE_FAILED" });
    await expect(pendingDraftSafety("new1")).rejects.toBeTruthy();
    expect(store().pendingByThread.new1).toBe("auto_allow");
  });

  it("没有草稿选择时不发命令", () => {
    store().moveDraftTo("new1");
    expect(pendingDraftSafety("new1")).toBeNull();
  });
});

describe("ensureLoaded 与旧键导入（§9.4）", () => {
  const legacy = JSON.stringify({
    state: { overrideByThread: { t1: false, [DRAFT_ACTIVATION_KEY]: false, t2: true, bad: 1 } },
    version: 1,
  });

  const seedLegacy = () => {
    scopedPersistStorage.getItem(PERSIST_KEY.THREAD_SAFETY_V1);
    scopedPersistStorage.setItem(PERSIST_KEY.THREAD_SAFETY_V1, legacy);
  };

  it("只导入真实对话 id 的布尔值", () => {
    expect(legacyEntries(legacy)).toEqual([
      { threadId: "t1", enabled: false },
      { threadId: "t2", enabled: true },
    ]);
    expect(legacyEntries("not json")).toEqual([]);
  });

  it("导入成功（含返回 0）后删除旧键，再拉 snapshot", async () => {
    seedLegacy();
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === "thread_safety_import" ? { imported: 0 } : snapshot(),
    );
    await store().ensureLoaded();
    expect(invokeCmd.mock.calls.map((call) => call[0])).toEqual([
      "thread_safety_import",
      "thread_safety_snapshot",
    ]);
    expect(scopedPersistStorage.getItem(PERSIST_KEY.THREAD_SAFETY_V1)).toBeNull();
    expect(store().loaded).toBe(true);
  });

  it("导入失败保留旧键，仍然拉 snapshot", async () => {
    seedLegacy();
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === "thread_safety_import") throw { code: "THREAD_SAFETY_STORAGE_FAILED" };
      return snapshot();
    });
    await store().ensureLoaded();
    expect(scopedPersistStorage.getItem(PERSIST_KEY.THREAD_SAFETY_V1)).toBe(legacy);
    expect(store().revision).toBe(5);
  });

  it("拉取期间已应用更新的事件：旧快照不回退，重拉一次", async () => {
    let calls = 0;
    invokeCmd.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        store().apply(event({ revision: 7 }));
        return snapshot({ revision: 5 });
      }
      return snapshot({ revision: 7 });
    });
    await store().ensureLoaded();
    expect(store().revision).toBe(7);
    expect(calls).toBe(2);
  });
});
