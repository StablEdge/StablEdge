// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { scopedPersistStorage } from "../platform/scopedStorage";
import { STORAGE_KEY } from "../platform/storage";
import { useChatStore } from "./chatStore";
import { useWorkspaceStore } from "./workspaceStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const loadMessagesMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

function threadRow(id: string) {
  return {
    id,
    title: id,
    created_at: 1,
    updated_at: 2,
    is_pinned: false,
    msg_count: 0,
    token_count: 0,
    summary: null,
    workspace_uuid: null,
    cache_epoch: 1,
    history_trim_fingerprint: "",
    structure_fingerprint: "",
    scope_fingerprint: "",
    archived_at: null,
  };
}

function saveSnapshot(groups: unknown, focusedGroupId: string) {
  localStorage.setItem(
    STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1,
    JSON.stringify({ version: 1, groups, focusedGroupId }),
  );
}

let rows: ReturnType<typeof threadRow>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  scopedPersistStorage.forgetHydration();
  rows = [];
  useChatStore.setState(useChatStore.getInitialState(), true);
  useChatStore.setState({ loadMessages: loadMessagesMock });
  useWorkspaceStore.setState({ syncForThread: vi.fn(() => Promise.resolve()) });
  loadMessagesMock.mockResolvedValue(undefined);
  invokeCmdMock.mockImplementation((command: string) => {
    if (command === CMD.THREAD_LIST) return Promise.resolve(rows);
    return Promise.resolve([]);
  });
});

describe("loadConversations 标签页重启恢复", () => {
  it("恢复重启前的分栏、标签顺序和当前对话，后续切换继续落盘", async () => {
    rows = [threadRow("t1"), threadRow("t2"), threadRow("t3")];
    saveSnapshot(
      [
        { id: "g1", tabIds: ["t1", "t2"], activeId: "t2" },
        { id: "g2", tabIds: ["t3"], activeId: "t3" },
      ],
      "g2",
    );

    await useChatStore.getState().loadConversations();

    const restored = useChatStore.getState();
    expect(restored.openTabIds).toEqual(["t3"]);
    expect(restored.activeThreadId).toBe("t3");
    expect(restored.focusedChatGroupId).toBe("g2");
    expect(restored.chatGroups).toEqual([
      { id: "g1", tabIds: ["t1", "t2"], activeId: "t2" },
      { id: "g2", tabIds: ["t3"], activeId: "t3" },
    ]);
    expect(loadMessagesMock).toHaveBeenCalledWith("t3");

    restored.focusChatGroup("g1");
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_KEY.SE_CONVERSATION_OPEN_TABS_V1) ?? "{}",
    );
    expect(stored.focusedGroupId).toBe("g1");
    expect(stored.groups[0].tabIds).toEqual(["t1", "t2"]);
    expect(stored.groups[0].activeId).toBe("t2");
  });

  it("没有快照时维持原启动行为，只打开启动对话", async () => {
    rows = [threadRow("t1"), threadRow("t2")];
    await useChatStore.getState().loadConversations();
    expect(useChatStore.getState().openTabIds).toEqual(["t1"]);
    expect(useChatStore.getState().activeThreadId).toBe("t1");
  });

  it("空标签快照恢复为空态，不强行打开最近对话", async () => {
    rows = [threadRow("t1")];
    saveSnapshot([{ id: "g1", tabIds: [], activeId: null }], "g1");
    await useChatStore.getState().loadConversations();
    expect(useChatStore.getState().openTabIds).toEqual([]);
    expect(useChatStore.getState().activeThreadId).toBeNull();
    expect(loadMessagesMock).not.toHaveBeenCalled();
  });
});
