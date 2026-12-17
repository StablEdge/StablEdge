/**
 * 岛内对话切换的控制器行为：切换回写偏好、新对话去重、删除后切到下一条、通知落点不出岛、
 * 进岛时把旧版单值偏好种进岛列表。
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../platform/dialog", () => ({ pickDirectoryPath: vi.fn() }));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  suspendBrowserViewsForOverlay: vi.fn(),
  resumeBrowserViewsForOverlay: vi.fn(),
}));

import type { Thread } from "../../entities/chat/types";
import type { WorkspaceInfo } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { revealNotificationTarget } from "../desktop-notification/useDesktopNotificationActivation";
import { resolveIslandThreadId } from "./islandController";
import {
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_THREADS,
  PREF_KEY_ISLAND_WORKSPACE,
} from "./islandPrefs";
import { readIslandThreadIds } from "./islandRoster";
import { useIslandStore } from "./islandStore";
import {
  deleteIslandThread,
  listIslandThreads,
  newIslandThread,
  revealIslandNotification,
  switchIslandThread,
} from "./islandThreadActions";

const WS: WorkspaceInfo = {
  uuid: "ws-island",
  path: "D:/island",
  name: "岛",
  created_at: "0",
  last_opened_at: "0",
  is_pinned: false,
  kind: "local",
  ssh_profile_id: null,
  availability: "available",
  archived_at: null,
};

function thread(id: string, patch: Partial<Thread> = {}): Thread {
  return { id, title: id, createdAt: 0, updatedAt: 0, workspaceUuid: WS.uuid, ...patch };
}

function setPrefs(values: Record<string, string>) {
  useUiPreferences.setState({
    loaded: true,
    values: { [PREF_KEY_ISLAND_WORKSPACE]: WS.uuid, ...values },
    set: (k, v) => useUiPreferences.setState((s) => ({ values: { ...s.values, [k]: v } })),
  });
}

function setChat(threads: Thread[], segments: Record<string, unknown[]> = {}) {
  useChatStore.setState({
    threads,
    activeThreadId: null,
    segmentsByThread: segments,
    streamingByThread: {},
    completedUnreadThreadIds: [],
  } as never);
}

const pref = (key: string) => useUiPreferences.getState().values[key];

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useIslandStore.setState({ form: "island", layout: "orb", transitioning: false });
  useWorkspaceStore.setState({
    state: {
      mode: "local",
      projects_home: null,
      projects_home_configured: true,
      active_workspace: null,
      workspaces: [WS],
    },
  } as never);
  setChat([]);
  setPrefs({});
});

describe("switchIslandThread", () => {
  it("writes island.threadId back, registers the thread and switches chatStore", () => {
    setChat([thread("a"), thread("b")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "a", [PREF_KEY_ISLAND_THREADS]: '["a","b"]' });
    switchIslandThread("b");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("b");
    expect(useChatStore.getState().activeThreadId).toBe("b");
    expect(readIslandThreadIds()).toEqual(["a", "b"]);
  });
});

describe("island roster (source marker)", () => {
  it("lists only threads created in the island, never other project threads", () => {
    setChat([
      thread("island-1", { updatedAt: 1 }),
      thread("project-old", { updatedAt: 9 }),
      thread("other-ws", { workspaceUuid: "ws-other" }),
    ]);
    setPrefs({ [PREF_KEY_ISLAND_THREADS]: '["island-1","other-ws"]' });
    expect(listIslandThreads().map((t) => t.id)).toEqual(["island-1"]);
  });

  it("seeds the legacy single island.threadId into the list on first resolve", () => {
    setChat([thread("legacy")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "legacy" });
    expect(pref(PREF_KEY_ISLAND_THREADS)).toBeUndefined();
    expect(resolveIslandThreadId()).toBe("legacy");
    expect(JSON.parse(pref(PREF_KEY_ISLAND_THREADS)!)).toEqual(["legacy"]);
  });

  it("falls back to another island thread when the stored one is gone", () => {
    setChat([thread("kept", { updatedAt: 5 })]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "deleted", [PREF_KEY_ISLAND_THREADS]: '["kept"]' });
    expect(resolveIslandThreadId()).toBe("kept");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("kept");
  });

  it("registers every thread created from the capsule", () => {
    setChat([thread("busy", { msgCount: 3 })]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "busy" });
    newIslandThread();
    const created = pref(PREF_KEY_ISLAND_THREAD)!;
    expect(created).not.toBe("busy");
    expect(readIslandThreadIds()).toEqual(expect.arrayContaining(["busy", created]));
    expect(listIslandThreads().map((t) => t.id)).toContain(created);
  });
});

describe("newIslandThread de-duplication", () => {
  it("does nothing when the current thread is still empty", () => {
    setChat([thread("empty")], { empty: [] });
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "empty" });
    newIslandThread();
    newIslandThread();
    expect(useChatStore.getState().threads).toHaveLength(1);
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("empty");
  });

  it("switches to an empty thread already in the island list", () => {
    setChat([thread("busy", { msgCount: 2 }), thread("blank")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "busy", [PREF_KEY_ISLAND_THREADS]: '["busy","blank"]' });
    newIslandThread();
    expect(useChatStore.getState().threads).toHaveLength(2);
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("blank");
  });

  it("does not reuse an empty thread that is not an island thread", () => {
    setChat([thread("busy", { msgCount: 2 }), thread("project-blank")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "busy" });
    newIslandThread();
    expect(useChatStore.getState().threads).toHaveLength(3);
    expect(pref(PREF_KEY_ISLAND_THREAD)).not.toBe("project-blank");
  });

  it("treats a streaming or non-empty thread as not empty", () => {
    setChat([thread("live")], { live: [{ id: "s" }] });
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "live" });
    newIslandThread();
    expect(useChatStore.getState().threads).toHaveLength(2);
  });
});

describe("deleteIslandThread", () => {
  const three = () => [
    thread("t1", { updatedAt: 3, msgCount: 1 }),
    thread("t2", { updatedAt: 2, msgCount: 1 }),
    thread("t3", { updatedAt: 1, msgCount: 1 }),
  ];
  const ids = '["t1","t2","t3"]';

  it("switches to the next thread in list order after deleting the current one", async () => {
    setChat(three());
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "t2", [PREF_KEY_ISLAND_THREADS]: ids });
    await deleteIslandThread("t2");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("t3");
    expect(readIslandThreadIds()).not.toContain("t2");
    // 岛里删对话是用户主动删：连带删子代理对话（Q-286-6）。
    expect(invokeCmd).toHaveBeenCalledWith(
      "thread_delete",
      expect.objectContaining({ id: "t2", cascadeSubagents: true }),
    );
  });

  it("falls back to the previous one when the last row is deleted", async () => {
    setChat(three());
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "t3", [PREF_KEY_ISLAND_THREADS]: ids });
    await deleteIslandThread("t3");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("t2");
  });

  it("keeps the current thread when deleting another one", async () => {
    setChat(three());
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "t1", [PREF_KEY_ISLAND_THREADS]: ids });
    await deleteIslandThread("t3");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("t1");
    expect(listIslandThreads().map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("creates one empty thread only after the last island thread is deleted", async () => {
    setChat([thread("only", { msgCount: 1 }), thread("project", { msgCount: 1 })]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "only" });
    await deleteIslandThread("only");
    const created = pref(PREF_KEY_ISLAND_THREAD)!;
    expect(created).not.toBe("only");
    expect(created).not.toBe("project");
    expect(listIslandThreads().map((t) => t.id)).toEqual([created]);
  });

  it("changes nothing when the host refuses to delete", async () => {
    setChat(three());
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "t1", [PREF_KEY_ISLAND_THREADS]: ids });
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === "thread_delete" ? Promise.reject(new Error("locked")) : Promise.resolve(undefined),
    );
    await deleteIslandThread("t1");
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("t1");
    expect(readIslandThreadIds()).toEqual(["t1", "t2", "t3"]);
  });
});

describe("notification activation in the island", () => {
  /** 宿主对形态 / 布局命令按请求回显状态，其余命令无返回。 */
  const hostEcho = () =>
    invokeCmd.mockImplementation((cmd: string, args?: { layout?: string }) => {
      const base = { anchor: null, orbSize: 112, capsuleWidth: 460, capsuleHeight: 680 };
      if (cmd === "window_set_island_layout") {
        return Promise.resolve({ ...base, form: "island", layout: args?.layout, hintSide: "left" });
      }
      if (cmd === "window_set_form") {
        return Promise.resolve({ ...base, form: "workspace", layout: "orb", hintSide: "left" });
      }
      return Promise.resolve(undefined);
    });

  it("switches to an island thread and expands the capsule without leaving the island", async () => {
    setChat([thread("a"), thread("b")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "a", [PREF_KEY_ISLAND_THREADS]: '["a","b"]' });
    hostEcho();
    revealNotificationTarget({ kind: "thread", thread_id: "b" } as never, revealIslandNotification);
    await vi.waitFor(() => expect(useIslandStore.getState().layout).toBe("capsule"));
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("b");
    expect(useChatStore.getState().activeThreadId).toBe("b");
    expect(useIslandStore.getState().form).toBe("island");
    expect(invokeCmd).not.toHaveBeenCalledWith("window_set_form", expect.anything());
  });

  it("still leaves the island for a thread that is not an island thread", async () => {
    setChat([thread("a"), thread("project")]);
    setPrefs({ [PREF_KEY_ISLAND_THREAD]: "a" });
    hostEcho();
    revealNotificationTarget(
      { kind: "thread", thread_id: "project" } as never,
      revealIslandNotification,
    );
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("window_set_form", {
        request: { form: "workspace" },
      }),
    );
    expect(pref(PREF_KEY_ISLAND_THREAD)).toBe("a");
    await vi.waitFor(() => expect(useIslandStore.getState().form).toBe("workspace"));
  });
});
