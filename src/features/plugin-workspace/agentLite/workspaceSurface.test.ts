/**
 * 侧栏面板发起 Agent 时由界面决定的部分：来源与权限、截图转存、工作区绑定、「当前对话」的锚点，
 * 以及面板锚在草稿上时把草稿迁成真实对话（契约 §3.1、第 10 节第 12、17、25 条）。
 * 面板锚点用真实的激活 store；chat store 换成只带相关字段的替身。输入框草稿真正搬键的用例在
 * chat/draft/useComposerDraftPersistence.test.tsx。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFT_THREAD_MODE_KEY } from "../../../stores/chatState";
import type { WorkspaceLeafId } from "../../../stores/workspaceLayoutTree";
import { COMPOSER_DRAFT_FLUSH_EVENT, NEW_THREAD_DRAFT_KEY } from "../../chat/draft/constants";
import { DRAFT_ACTIVATION_KEY, usePluginActivationStore } from "../pluginActivationStore";
import type { PluginWorkspaceEntry } from "../pluginWorkspaceStore";
import { workspaceAgentSurface } from "./workspaceSurface";

const order = vi.hoisted(() => [] as string[]);

interface FakeChat {
  activeThreadId: string | null;
  modeByThread: Record<string, string>;
  explicitModeByThread: Record<string, true>;
  draftWorkspaceUuid: string | null;
  switchThread: (threadId: string) => void;
}
const chat = vi.hoisted(() => ({ state: {} as FakeChat }));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => chat.state,
    setState: (patch: (state: FakeChat) => Partial<FakeChat>) =>
      Object.assign(chat.state, patch(chat.state)),
    subscribe: () => () => undefined,
  },
}));

vi.mock("../../../api/threadSafety", () => ({
  setThreadSafety: vi.fn().mockResolvedValue({ level: "auto_allow" }),
  getThreadSafetySnapshot: vi.fn(),
  importThreadSafety: vi.fn(),
}));

const drafts = vi.hoisted(() => ({ move: vi.fn() }));
vi.mock("../../chat/draft/composerDraftStorage", () => ({ moveComposerDraft: drafts.move }));

const host = vi.hoisted(() => ({ saveCapture: vi.fn() }));
vi.mock("../../../platform/pluginWorkspace", () => ({
  savePluginWorkspaceCaptureAttachment: host.saveCapture,
}));

const sessions = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ sessions: sessions.current }) },
}));

const LEAF = "plugin:demo.notes:main" as WorkspaceLeafId;
const OTHER_LEAF = "plugin:demo.board:main";
const CAPABILITIES = ["ui.workspace", "agent.lite", "agent.trigger"];

function entry(overrides: Partial<PluginWorkspaceEntry> = {}): PluginWorkspaceEntry {
  return {
    session: {
      plugin_id: "demo.notes",
      workspace_id: "main",
      instance_id: "inst-1",
      nonce: "nonce",
      placement: "replace_editor",
      title: "Notes",
      url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
      expires_at: 0,
    },
    definition: { pluginVersion: "1.2.0", capabilities: CAPABILITIES },
    titleOverride: null,
    dirty: false,
    snapshotVersion: null,
    ...overrides,
  } as PluginWorkspaceEntry;
}

function open(current: PluginWorkspaceEntry = entry()) {
  sessions.current = { [LEAF]: current };
  return workspaceAgentSurface(LEAF, current);
}

function anchors(): Record<string, string> {
  return usePluginActivationStore.getState().surfaceAnchors;
}

function anchor(leafId: string, threadKey: string): void {
  usePluginActivationStore.getState().anchorSurface(leafId, threadKey);
}

/** 取一份发送上下文，并像引擎那样在目标对话落实后回调。 */
function send(threadId: string, created: boolean, current = true) {
  const context = open().sendContext?.() ?? {};
  context.onThreadReady?.(threadId, created, current);
  return context;
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  const target = new EventTarget();
  target.addEventListener(COMPOSER_DRAFT_FLUSH_EVENT, () => order.push("flush"));
  vi.stubGlobal("window", target);
  drafts.move.mockImplementation(() => order.push("move"));
  chat.state = {
    activeThreadId: null,
    modeByThread: {},
    explicitModeByThread: {},
    draftWorkspaceUuid: null,
    switchThread: vi.fn(() => order.push("switch")),
  };
  usePluginActivationStore.setState({ surfaceAnchors: {}, activatedByThread: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("来源、权限、截图", () => {
  it("来源是这块面板的插件和实例，界面种类 workspace；权限用面板登记的", () => {
    const surface = open();

    expect(surface.origin).toEqual({
      pluginId: "demo.notes",
      instanceId: "inst-1",
      surfaceKind: "workspace",
    });
    expect(surface.capabilities).toBe(CAPABILITIES);
  });

  it("截图按这块面板的实例转存到目标对话", async () => {
    host.saveCapture.mockResolvedValue({ id: "att-1" });

    await expect(
      open().saveCapture?.({ blobId: "blob-1", providerId: "shot" }, "thread-9"),
    ).resolves.toEqual({ id: "att-1" });
    expect(host.saveCapture).toHaveBeenCalledExactlyOnceWith(
      "inst-1",
      "blob-1",
      "thread-9",
      "shot",
    );
  });
});

describe("工作区绑定", () => {
  it("没发布过快照：不带绑定，也不因此拒绝", () => {
    expect(open().sendContext?.()).not.toHaveProperty("pluginBindings");
  });

  it("发布过快照：带这块面板的绑定", () => {
    const surface = open(entry({ snapshotVersion: 3 }));

    expect(surface.sendContext?.().pluginBindings).toEqual([
      {
        kind: "surface",
        instance_id: "inst-1",
        plugin_id: "demo.notes",
        plugin_version: "1.2.0",
        workspace_id: "main",
        snapshot_version: 3,
        skill_name: "plugin.demo.notes",
      },
    ]);
  });

  it("同一个位置已换成别的实例、或面板已关：不带绑定", () => {
    const surface = open(entry({ snapshotVersion: 3 }));
    const replaced = entry({ snapshotVersion: 5 });
    replaced.session = { ...replaced.session, instance_id: "inst-2" };

    sessions.current = { [LEAF]: replaced };
    expect(surface.sendContext?.()).not.toHaveProperty("pluginBindings");
    sessions.current = {};
    expect(surface.sendContext?.()).not.toHaveProperty("pluginBindings");
  });
});

describe("「当前对话」的锚点", () => {
  it("锚在真实对话上：发到它，发完锚点不变、不切对话", () => {
    anchor(LEAF, "t1");
    chat.state.activeThreadId = "t2";

    const context = send("t1", false);

    expect(context.anchorThreadId).toBe("t1");
    expect(anchors()).toEqual({ [LEAF]: "t1" });
    expect(order).toEqual([]);
  });

  it("还没有锚点：用用户此刻看着的对话，发出时把面板锚上去", () => {
    chat.state.activeThreadId = "t2";

    const context = send("t2", false);

    expect(context.anchorThreadId).toBe("t2");
    expect(anchors()).toEqual({ [LEAF]: "t2" });
    expect(order).toEqual([]);
  });

  it("还没有锚点且用户正看着草稿：按草稿处理，新建后迁草稿并把面板锚上去", () => {
    chat.state.activeThreadId = null;

    const context = send("t-new", true);

    expect(context.anchorThreadId).toBeNull();
    expect(anchors()).toEqual({ [LEAF]: "t-new" });
    expect(order).toEqual(["flush", "move", "switch"]);
  });

  it("每次发送现取锚点：两次发送之间改了锚点，用新的", () => {
    const surface = open();
    anchor(LEAF, "t1");
    const first = surface.sendContext?.();
    anchor(LEAF, "t2");
    const second = surface.sendContext?.();

    expect([first?.anchorThreadId, second?.anchorThreadId]).toEqual(["t1", "t2"]);
  });
});

describe("面板锚在草稿上：草稿迁成新建的真实对话", () => {
  beforeEach(() => {
    anchor(LEAF, DRAFT_ACTIVATION_KEY);
    anchor(OTHER_LEAF, DRAFT_ACTIVATION_KEY);
    anchor("plugin:demo.canvas:main", "t1");
    chat.state.modeByThread = { [DRAFT_THREAD_MODE_KEY]: "agent", t1: "ask" };
    chat.state.explicitModeByThread = { [DRAFT_THREAD_MODE_KEY]: true };
    chat.state.draftWorkspaceUuid = "ws-1";
  });

  function expectMigrated(): void {
    expect(anchors()).toEqual({
      [LEAF]: "t-new",
      [OTHER_LEAF]: "t-new",
      "plugin:demo.canvas:main": "t1",
    });
    expect(chat.state.modeByThread).toEqual({ t1: "ask", "t-new": "agent" });
    expect(chat.state.explicitModeByThread).toEqual({ "t-new": true });
    expect(chat.state.draftWorkspaceUuid).toBeNull();
    expect(drafts.move).toHaveBeenCalledExactlyOnceWith(NEW_THREAD_DRAFT_KEY, "t-new");
  }

  it("用户正看着草稿：锚点、档位、项目、输入框草稿都迁过去，并切到新对话", () => {
    chat.state.activeThreadId = null;

    const context = send("t-new", true);

    expect(context.anchorThreadId).toBeNull();
    expectMigrated();
    expect(chat.state.switchThread).toHaveBeenCalledExactlyOnceWith("t-new");
    // 先让输入框把防抖中的字落盘，再搬键，最后才切对话。
    expect(order).toEqual(["flush", "move", "switch"]);
  });

  it("用户正看着别的对话：照样迁，但不把用户切走", () => {
    chat.state.activeThreadId = "t9";

    const context = send("t-new", true);

    expect(context.anchorThreadId).toBeNull();
    expectMigrated();
    expect(chat.state.switchThread).not.toHaveBeenCalled();
    expect(order).toEqual(["flush", "move"]);
  });

  it("thread 指定 new 或 id（不是「当前对话」）：不迁草稿、不动锚点、不切对话", () => {
    send("t-other", true, false);

    expect(anchors()[LEAF]).toBe(DRAFT_ACTIVATION_KEY);
    expect(chat.state.modeByThread).toHaveProperty(DRAFT_THREAD_MODE_KEY);
    expect(chat.state.draftWorkspaceUuid).toBe("ws-1");
    expect(order).toEqual([]);
  });
});

describe("面板锚着的对话已被删掉", () => {
  it("引擎新建对话后面板改锚过去；草稿和别的面板不动，不切对话", () => {
    anchor(LEAF, "t-gone");
    anchor(OTHER_LEAF, DRAFT_ACTIVATION_KEY);
    chat.state.activeThreadId = null;
    chat.state.modeByThread = { [DRAFT_THREAD_MODE_KEY]: "agent" };
    chat.state.draftWorkspaceUuid = "ws-1";

    const context = send("t-new", true);

    expect(context.anchorThreadId).toBe("t-gone");
    expect(anchors()).toEqual({ [LEAF]: "t-new", [OTHER_LEAF]: DRAFT_ACTIVATION_KEY });
    expect(chat.state.modeByThread).toEqual({ [DRAFT_THREAD_MODE_KEY]: "agent" });
    expect(chat.state.draftWorkspaceUuid).toBe("ws-1");
    expect(order).toEqual([]);
  });
});
