import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useEditorStore } from "../../../stores/editorStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { useWorkspaceLayoutStore } from "../../../stores/workspaceLayoutStore";
import { usePaneCloseSlideStore } from "../../../stores/paneCloseSlideStore";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import {
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../../components/Layout/layoutPrefs";
import { CHAT_PANE_ID_EDITOR } from "../../chat-workspace/constants";
import { useChatPaneFocusStore } from "../../workspace-search/chatPaneFocusStore";
import { readChatPaneHiddenFlags } from "../../chat-workspace/chatPaneVisibility";
import { usePaneVisibilityItems } from "../../chat-workspace/usePaneVisibilityItems";
import { ChatViewToolbar } from "./ChatViewToolbar";
import { editorPaneSide } from "./editorToggle";

const openHome = vi.fn();
const PANE_ID = "pane-a";

function row(first: WorkspaceNode, second: WorkspaceNode): WorkspaceNode {
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio: 0.5,
    children: [first, second],
  };
}

const CHAT_THEN_EDITOR = row(
  makeWorkspaceLeaf("conversation"),
  makeWorkspaceLeaf(editorLeafId(PANE_ID)),
);
const EDITOR_THEN_CHAT = row(
  makeWorkspaceLeaf(editorLeafId(PANE_ID)),
  makeWorkspaceLeaf("conversation"),
);

/** 只开对话区与编辑器（文件、终端隐藏），便于验证「至少保留一栏」。 */
function setPanes({ editor, conversation = false }: { editor: boolean; conversation?: boolean }) {
  act(() =>
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_FILE_PANEL_HIDDEN]: "1",
        [PREF_KEY_TERMINAL_PANEL_HIDDEN]: "1",
        [PREF_KEY_CONVERSATION_HIDDEN]: conversation ? "1" : "0",
        [PREF_KEY_EDITOR_PANEL_HIDDEN]: editor ? "1" : "0",
      },
    }),
  );
}

function TopbarEditorItem() {
  const item = usePaneVisibilityItems().find((i) => i.id === CHAT_PANE_ID_EDITOR);
  return <span data-testid="topbar-editor" data-visible={String(item?.visible)} />;
}

beforeEach(async () => {
  await initI18n("zh-CN");
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  useWorkspaceLayoutStore.setState({ root: CHAT_THEN_EDITOR });
  useEditorStore.setState({ openHome, activePaneId: PANE_ID });
  useChatPaneFocusStore.setState({ activeChatPaneId: "conversation" });
  usePaneCloseSlideStore.setState({ closing: new Set(), sliding: 0 });
  openHome.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ChatViewToolbar 编辑器开关", () => {
  it("产物大窗口展开时隐藏", () => {
    render(<ChatViewToolbar hidden />);
    expect(screen.queryByTestId("chat-view-toolbar")).toBeNull();
  });

  it("右上角只剩编辑器开关一个按钮", () => {
    setPanes({ editor: true });
    render(<ChatViewToolbar hidden={false} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "对话布局" })).toBeNull();
  });

  it("隐藏时：显示编辑器、没有标签开主页、焦点栏切到编辑器；文案与 aria-pressed 跟着变", () => {
    useEditorStore.setState({ tabs: [] });
    setPanes({ editor: true });
    render(<ChatViewToolbar hidden={false} />);
    const button = screen.getByRole("button", { name: "显示编辑器" });
    expect(button).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(button);
    expect(readChatPaneHiddenFlags().editor).toBe(false);
    expect(openHome).toHaveBeenCalledTimes(1);
    expect(useChatPaneFocusStore.getState().activeChatPaneId).toBe(CHAT_PANE_ID_EDITOR);
    const after = screen.getByRole("button", { name: "隐藏编辑器" });
    expect(after).toHaveAttribute("aria-pressed", "true");
  });

  it("显示时：点一下隐藏编辑器栏，不开新标签", () => {
    setPanes({ editor: false });
    render(<ChatViewToolbar hidden={false} />);
    fireEvent.click(screen.getByRole("button", { name: "隐藏编辑器" }));
    expect(readChatPaneHiddenFlags().editor).toBe(true);
    expect(openHome).not.toHaveBeenCalled();
  });

  it("编辑器是最后一个可见板块时不隐藏（至少保留一栏）", () => {
    setPanes({ editor: false, conversation: true });
    render(<ChatViewToolbar hidden={false} />);
    fireEvent.click(screen.getByRole("button", { name: "隐藏编辑器" }));
    expect(readChatPaneHiddenFlags().editor).toBe(false);
  });

  it("与顶部栏的编辑器显隐开关同一个状态", () => {
    setPanes({ editor: true });
    render(
      <>
        <ChatViewToolbar hidden={false} />
        <TopbarEditorItem />
      </>,
    );
    expect(screen.getByTestId("topbar-editor")).toHaveAttribute("data-visible", "false");
    fireEvent.click(screen.getByRole("button", { name: "显示编辑器" }));
    expect(screen.getByTestId("topbar-editor")).toHaveAttribute("data-visible", "true");
  });

  it("滑入还没结束时不抢焦点，滑入结束后才聚焦编辑器", () => {
    type EditorTab = ReturnType<typeof useEditorStore.getState>["tabs"][number];
    useEditorStore.setState({ tabs: [{ id: "t1" } as EditorTab] });
    setPanes({ editor: true });
    render(<ChatViewToolbar hidden={false} />);
    // 模拟布局分支已登记滑入。
    usePaneCloseSlideStore.setState({ sliding: 1 });
    fireEvent.click(screen.getByRole("button", { name: "显示编辑器" }));

    // 编辑器分屏在滑入期间才挂上（activePaneId 以显示后编辑器 store 的为准）。
    const pane = document.createElement("div");
    pane.setAttribute("data-editor-pane-id", useEditorStore.getState().activePaneId);
    const input = document.createElement("textarea");
    pane.appendChild(input);
    document.body.appendChild(pane);
    expect(document.activeElement).not.toBe(input);
    act(() => usePaneCloseSlideStore.setState({ sliding: 0 }));
    expect(document.activeElement).toBe(input);
    pane.remove();
  });

  it("图标实心的一侧跟随编辑器所在的一侧", () => {
    setPanes({ editor: false });
    const { container, rerender } = render(<ChatViewToolbar hidden={false} />);
    expect(container.querySelector("svg")).toHaveAttribute("data-editor-side", "right");
    act(() => useWorkspaceLayoutStore.setState({ root: EDITOR_THEN_CHAT }));
    rerender(<ChatViewToolbar hidden={false} />);
    expect(container.querySelector("svg")).toHaveAttribute("data-editor-side", "left");
    expect(container.querySelector("[data-icon-part='fill']")).toHaveAttribute(
      "fill",
      "currentColor",
    );
    expect(editorPaneSide(null)).toBe("right");
  });
});
