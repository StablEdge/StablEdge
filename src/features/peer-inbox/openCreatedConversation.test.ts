// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CHAT_GROUP_ID,
  chatGroupTabs,
  initialChatGroups,
} from "../../stores/chatActions/chatGroupActions";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { openCreatedConversation } from "./openCreatedConversation";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenHostEventInWindow: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const FOCUSED = DEFAULT_CHAT_GROUP_ID;
const OTHER_GROUP = "chat-group-other";

const PAYLOAD = {
  thread_id: "thread-new",
  from_thread_id: "thread-from",
  workspace_uuid: null,
  title: "整理会议纪要",
  model_key: null,
  reasoning_effort: null,
};

function seed(overrides: Partial<ReturnType<typeof useChatStore.getState>> = {}): void {
  // 会话列表刷新由 Host 拉取；这里只把结果塞回 store，避免依赖 THREAD_LIST 的行形状。
  useChatStore.setState({
    _loaded: true,
    threads: [
      { id: "thread-from", title: "发起对话", createdAt: 1, updatedAt: 2, workspaceUuid: null },
      { id: "thread-new", title: "整理会议纪要", createdAt: 3, updatedAt: 3, workspaceUuid: null },
    ],
    activeThreadId: "thread-from",
    openTabIds: ["thread-from"],
    ...initialChatGroups(),
    modeByThread: {},
    ...overrides,
  });
  useChatStore.setState({
    refreshThreadList: async () => undefined,
  });
  useModelStore.setState({
    selectedModelKey: "default-model",
    modelByThread: { "thread-from": "from-model" },
    thinkingByThread: { "thread-from": true },
    enableThinking: false,
    models: [
      { key: "from-model", label: "From", displayName: "From" },
      { key: "picked-model", label: "Picked", displayName: "Picked" },
    ],
  });
  setWindowWorkspace(null);
}

/** 本窗口当前的项目（null = 全局窗口）。 */
function setWindowWorkspace(uuid: string | null): void {
  useWorkspaceStore.setState({
    state: { active_workspace: uuid ? { uuid } : null } as never,
  });
}

beforeEach(() => {
  localStorage.clear();
  seed();
});

describe("openCreatedConversation", () => {
  it("opens the new tab in the pane holding the sender and keeps the current one", async () => {
    await openCreatedConversation(PAYLOAD);

    const state = useChatStore.getState();
    expect(state.openTabIds).toContain("thread-new");
    expect(state.activeThreadId).toBe("thread-from");
    expect(state.modeByThread["thread-new"]).toBe("agent");
    expect(useModelStore.getState().modelByThread["thread-new"]).toBe("from-model");
    expect(useModelStore.getState().thinkingByThread["thread-new"]).toBe(true);
  });

  it("does not steal focus from another pane", async () => {
    seed({
      activeThreadId: "thread-other",
      openTabIds: ["thread-other"],
      chatGroups: [
        { id: FOCUSED, tabIds: ["thread-from"], activeId: "thread-from" },
        { id: OTHER_GROUP, tabIds: ["thread-other"], activeId: "thread-other" },
      ],
      focusedChatGroupId: OTHER_GROUP,
    });

    await openCreatedConversation(PAYLOAD);

    const state = useChatStore.getState();
    expect(chatGroupTabs(state, FOCUSED)).toContain("thread-new");
    expect(state.activeThreadId).toBe("thread-other");
    expect(chatGroupTabs(state, OTHER_GROUP)).toEqual(["thread-other"]);
    // 模式仍然固定为 Lite，只是标签落在发起对话那一栏。
    expect(state.modeByThread["thread-new"]).toBe("agent");
  });

  it("only refreshes the sidebar when the sender is not open in this window", async () => {
    seed({
      threads: [
        {
          id: "thread-new",
          title: "整理会议纪要",
          createdAt: 3,
          updatedAt: 3,
          workspaceUuid: null,
        },
      ],
      openTabIds: ["thread-x"],
      activeThreadId: "thread-x",
    });

    await openCreatedConversation(PAYLOAD);

    const state = useChatStore.getState();
    expect(state.openTabIds).toEqual(["thread-x"]);
    expect(state.activeThreadId).toBe("thread-x");
    // 全局对话是广播：没开发起对话的窗口不拿自己的模型去钉。
    expect(useModelStore.getState().modelByThread["thread-new"]).toBeUndefined();
    expect(state.modeByThread["thread-new"]).toBeUndefined();
  });

  it("only hints in the sender's window when the conversation lands in another project", async () => {
    await openCreatedConversation({ ...PAYLOAD, workspace_uuid: "ws-2" });

    const state = useChatStore.getState();
    expect(state.openTabIds).toEqual(["thread-from"]);
    expect(state.activeThreadId).toBe("thread-from");
    // 模型仍由开着发起对话的窗口钉：首信可能就是它认领的。
    expect(useModelStore.getState().modelByThread["thread-new"]).toBe("from-model");
  });

  it("opens the tab in the window that has the target project open", async () => {
    // 另一个窗口：没开发起对话，当前项目就是目标项目。
    seed({ openTabIds: ["thread-x"], activeThreadId: "thread-x" });
    setWindowWorkspace("ws-2");

    await openCreatedConversation({ ...PAYLOAD, workspace_uuid: "ws-2" });

    const state = useChatStore.getState();
    expect(state.openTabIds).toEqual(["thread-x", "thread-new"]);
    expect(state.activeThreadId).toBe("thread-x");
    expect(state.modeByThread["thread-new"]).toBe("agent");
  });

  it("windows of other projects only refresh the sidebar", async () => {
    seed({ openTabIds: ["thread-x"], activeThreadId: "thread-x" });
    setWindowWorkspace("ws-3");

    await openCreatedConversation({ ...PAYLOAD, workspace_uuid: "ws-2" });

    expect(useChatStore.getState().openTabIds).toEqual(["thread-x"]);
    expect(useModelStore.getState().modelByThread["thread-new"]).toBeUndefined();
  });

  it("pins the model chosen on the approval card when this window offers it", async () => {
    await openCreatedConversation({ ...PAYLOAD, model_key: "picked-model" });

    expect(useModelStore.getState().modelByThread["thread-new"]).toBe("picked-model");
  });

  it("remembers the effort chosen on the card for the new conversation only", async () => {
    useModelStore.setState({ effortByModel: { "picked-model": "low" }, effortByThread: {} });
    await openCreatedConversation({
      ...PAYLOAD,
      model_key: "picked-model",
      reasoning_effort: "high",
    });

    const models = useModelStore.getState();
    expect(models.effortByThread).toEqual({ "thread-new": "high" });
    expect(models.effortByModel).toEqual({ "picked-model": "low" });
  });

  it("pins thinking on with the card's effort even if the sender had it off", async () => {
    useModelStore.setState({ thinkingByThread: { "thread-from": false }, effortByThread: {} });
    await openCreatedConversation({
      ...PAYLOAD,
      model_key: "picked-model",
      reasoning_effort: "high",
    });

    const models = useModelStore.getState();
    expect(models.thinkingByThread["thread-new"]).toBe(true);
    expect(models.thinkingByThread["thread-from"]).toBe(false);
  });

  it("keeps the sender's thinking switch when no effort was chosen", async () => {
    useModelStore.setState({ thinkingByThread: { "thread-from": false }, effortByThread: {} });
    await openCreatedConversation(PAYLOAD);

    const models = useModelStore.getState();
    expect(models.thinkingByThread["thread-new"]).toBe(false);
    expect(models.effortByThread["thread-new"]).toBeUndefined();
  });

  it("falls back to the sender's model when the chosen one is not offered here", async () => {
    await openCreatedConversation({ ...PAYLOAD, model_key: "retired-model" });

    expect(useModelStore.getState().modelByThread["thread-new"]).toBe("from-model");
  });

  it("ignores the conversation itself and unknown ids", async () => {
    await openCreatedConversation({ ...PAYLOAD, thread_id: "thread-from" });
    await openCreatedConversation({ ...PAYLOAD, thread_id: "" });

    expect(useChatStore.getState().openTabIds).toEqual(["thread-from"]);
  });
});
