import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../conversation-search", () => ({
  openConversationSearchModal: vi.fn(),
}));

const conversationOpen = vi.fn();
vi.mock("../conversation-find/conversationFindStore", () => ({
  useConversationFindStore: {
    getState: () => ({ open: conversationOpen }),
  },
}));

const fileSearchOpenView = vi.fn();
vi.mock("../file-search/fileSearchStore", () => ({
  useFileSearchStore: {
    getState: () => ({ openView: fileSearchOpenView }),
  },
}));

const openActiveMonacoFind = vi.fn(() => true);
vi.mock("./monacoFind", () => ({
  openActiveMonacoFind: () => openActiveMonacoFind(),
}));

let activeThreadId: string | null = "thread-1";
vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({ activeThreadId }),
  },
}));

vi.mock("../../stores/editorStore", () => ({
  useEditorStore: {
    getState: () => ({ activeKey: "file-1" }),
  },
}));

vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({ state: { active_workspace: { uuid: "ws-1" } } }),
  },
}));

let prefValues: Record<string, string | undefined> = {};
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => ({ values: prefValues }),
  },
}));

vi.mock("../../stores/workspaceLayoutStore", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({ root: defaultWorkspaceLayout("pane-root") }),
  },
}));

import { openConversationSearchModal } from "../conversation-search";
import { defaultWorkspaceLayout } from "../../stores/workspaceLayoutTree";
import { useChatPaneFocusStore } from "./chatPaneFocusStore";
import { handleWorkspaceFindShortcut } from "./dispatch";
import {
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_FILE,
} from "../chat-workspace/constants";
import {
  PREF_KEY_ACTIVE_PAGE,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";

/** 普通 DOM 目标：`closest` 只在给定选择器命中时返回自身。 */
function domTarget(matches: string[] = []): EventTarget {
  return {
    closest: (selector: string) =>
      matches.some((m) => selector.includes(m)) ? ({} as Element) : null,
  } as unknown as EventTarget;
}

function keyEvent(partial: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    target: domTarget(),
    ...partial,
  } as unknown as KeyboardEvent;
}

describe("handleWorkspaceFindShortcut", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openActiveMonacoFind.mockReturnValue(true);
    activeThreadId = "thread-1";
    prefValues = {};
    useChatPaneFocusStore.setState({ activeChatPaneId: CHAT_PANE_ID_CONVERSATION });
  });

  it("opens global conversation search on Mod+Shift+F", () => {
    const event = keyEvent({ key: "f", ctrlKey: true, shiftKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(openConversationSearchModal).toHaveBeenCalled();
  });

  it("still dispatches when focus sits in a plain text input", () => {
    const event = keyEvent({ key: "f", ctrlKey: true, target: domTarget() });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(conversationOpen).toHaveBeenCalledWith("thread-1");
  });

  it("yields to Monaco and terminal when focus is inside them", () => {
    for (const owner of [".monaco-editor", ".xterm"]) {
      const event = keyEvent({ key: "f", ctrlKey: true, target: domTarget([owner]) });
      expect(handleWorkspaceFindShortcut(event)).toBe(false);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });

  it("yields to Office editors, which handle Ctrl+F on their own root", () => {
    const event = keyEvent({ key: "f", ctrlKey: true, target: domTarget(["data-office-editor"]) });
    expect(handleWorkspaceFindShortcut(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(conversationOpen).not.toHaveBeenCalled();
  });

  it("triggers Monaco native find when the editor pane is focused from outside", () => {
    // 偏好全空会命中新安装预设（仅对话、编辑器隐藏），这里要的是编辑器栏可见的情形。
    prefValues = { [PREF_KEY_EDITOR_PANEL_HIDDEN]: "0" };
    useChatPaneFocusStore.setState({ activeChatPaneId: CHAT_PANE_ID_EDITOR });
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(openActiveMonacoFind).toHaveBeenCalled();
  });

  it("opens the file pane search view", () => {
    prefValues = { [PREF_KEY_FILE_PANEL_HIDDEN]: "0" };
    useChatPaneFocusStore.setState({ activeChatPaneId: CHAT_PANE_ID_FILE });
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(fileSearchOpenView).toHaveBeenCalledWith("ws-1");
  });

  it("opens conversation find for conversation pane", () => {
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(conversationOpen).toHaveBeenCalledWith("thread-1");
  });

  it("falls back to a visible pane when the remembered pane is hidden", () => {
    prefValues = { [PREF_KEY_FILE_PANEL_HIDDEN]: "1" };
    useChatPaneFocusStore.setState({ activeChatPaneId: CHAT_PANE_ID_FILE });
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(fileSearchOpenView).not.toHaveBeenCalled();
    expect(conversationOpen).toHaveBeenCalledWith("thread-1");
  });

  it("does not cross panes when the focused pane is visible but empty", () => {
    activeThreadId = null;
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(false);
    expect(fileSearchOpenView).not.toHaveBeenCalled();
  });

  it("stays inert outside the chat workspace", () => {
    prefValues = { [PREF_KEY_ACTIVE_PAGE]: "settings" };
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(false);
    expect(conversationOpen).not.toHaveBeenCalled();
  });

  it("falls back to the file pane when the conversation is hidden", () => {
    prefValues = { [PREF_KEY_CONVERSATION_HIDDEN]: "1" };
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(fileSearchOpenView).toHaveBeenCalledWith("ws-1");
  });

  // 四栏全隐藏时渲染层强制回显对话栏，调度必须 follow 同一规则。
  it("keeps the conversation reachable when every pane is hidden", () => {
    prefValues = {
      [PREF_KEY_FILE_PANEL_HIDDEN]: "1",
      [PREF_KEY_CONVERSATION_HIDDEN]: "1",
      [PREF_KEY_EDITOR_PANEL_HIDDEN]: "1",
      [PREF_KEY_TERMINAL_PANEL_HIDDEN]: "1",
    };
    const event = keyEvent({ key: "f", ctrlKey: true });
    expect(handleWorkspaceFindShortcut(event)).toBe(true);
    expect(conversationOpen).toHaveBeenCalledWith("thread-1");
  });
});
