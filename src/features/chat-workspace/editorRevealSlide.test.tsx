import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatWorkspaceLayoutView } from "./ChatWorkspaceLayoutView";
import { resolveChatPaneVisibility, useChatPaneHiddenFlags } from "./chatPaneVisibility";
import { toggleEditorPane } from "./editorPaneToggle";
import type { ChatPaneLayout } from "./useChatPaneLayout";
import {
  PANE_CLOSE_SLIDE_MS,
  PANE_SLIDING_ATTR,
  isInsideSlidingPane,
  usePaneCloseSlideStore,
} from "../../stores/paneCloseSlideStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  type WorkspaceRenderNode,
} from "../../stores/workspaceLayoutTree";

vi.mock("../../components/Chat/ChatView", () => ({ ChatView: () => <div /> }));
vi.mock("./project-files", () => ({ ProjectFilePanel: () => <div /> }));
vi.mock("../../components/editor/EditorPaneSlot", () => ({
  EditorPaneSlot: () => <div data-testid="editor-pane" />,
  EditorWorkspaceEffects: () => null,
}));
vi.mock("../plugin-workspace/PluginWorkspaceMountLayer", () => ({
  PluginWorkspaceLayoutSlot: () => <div />,
}));
vi.mock("../terminal-workspace/TerminalWorkspacePane", () => ({
  TerminalWorkspacePane: () => <div />,
}));
vi.mock("../chat-peek/ChatPeekLayer", () => ({ ChatPeekLayer: () => null }));
vi.mock("../chat-peek/chatPeekStore", () => ({
  useChatPeekStore: Object.assign(
    (selector: (state: { target: null }) => unknown) => selector({ target: null }),
    { getState: () => ({ target: null }) },
  ),
  pinPeek: vi.fn(),
}));
vi.mock("./layout-editor/LayoutEditorPage", () => ({ LayoutEditorPage: () => null }));
vi.mock("../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ tabs: [{ id: "home" }], openHome: vi.fn() }) },
}));
vi.mock("../../stores/workspaceLayoutStore", () => {
  const state = { editorPaneIds: ["pane-a"], setSplitRatio: vi.fn() };
  const store = (selector: (s: typeof state) => unknown) => selector(state);
  store.getState = () => state;
  return { useWorkspaceLayoutStore: store };
});

const CONTAINER_PX = 1000;
/** 两帧 rAF（setup 里 rAF 被换成 0ms 定时器）在假时钟下推进的时长。 */
const TWO_FRAMES_MS = 40;
const SLIDE_SETTLE_MS = 400;

const root: WorkspaceRenderNode = {
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.ROW,
  ratio: 0.5,
  path: [],
  children: [
    { type: "leaf", leafId: "conversation" },
    { type: "leaf", leafId: editorLeafId("pane-a") },
  ],
};

/** 与 AppLayout 同一数据流：订阅显隐偏好，换算成布局视图要的 props。 */
function Harness() {
  const hidden = useChatPaneHiddenFlags();
  const visibility = resolveChatPaneVisibility(hidden);
  const hiddenPanes = {
    file: !visibility.file,
    conversation: !visibility.conversation,
    editor: !visibility.editor,
    terminal: !visibility.terminal,
  };
  const layout: ChatPaneLayout = {
    root,
    visibleRoot: root,
    hiddenPanes,
    filePanelHidden: hiddenPanes.file,
    conversationHidden: hiddenPanes.conversation,
    editorPanelHidden: hiddenPanes.editor,
    terminalPanelHidden: hiddenPanes.terminal,
    expandedSidebarDockMinWidth: 0,
  };
  return <ChatWorkspaceLayoutView layout={layout} />;
}

function editorSlot(container: HTMLElement): HTMLElement {
  const leaf = container.querySelector('[data-workspace-leaf="editor:pane-a"]') as HTMLElement;
  return leaf.parentElement?.parentElement as HTMLElement;
}

describe("编辑器开关的滑入 / 滑出（真实切换路径）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const hiddenSelf = (this as HTMLElement).classList.contains("hidden");
      const width = hiddenSelf ? 0 : CONTAINER_PX / 2;
      return { left: 0, top: 0, width, height: 800, right: width, bottom: 800 } as DOMRect;
    });
    usePaneCloseSlideStore.setState({ closing: new Set(), sliding: 0 });
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: "x",
        [PREF_KEY_FILE_PANEL_HIDDEN]: "1",
        [PREF_KEY_CONVERSATION_HIDDEN]: "0",
        [PREF_KEY_EDITOR_PANEL_HIDDEN]: "1",
        [PREF_KEY_TERMINAL_PANEL_HIDDEN]: "1",
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("toggleEditorPane 显示编辑器：起点帧停在 0 且不带过渡，随后带过渡展开到目标尺寸", () => {
    const { container } = render(<Harness />);
    expect(editorSlot(container)).toHaveClass("hidden");

    act(() => void toggleEditorPane());
    const slot = editorSlot(container);
    expect(slot).not.toHaveClass("hidden");
    expect(slot).toHaveAttribute(PANE_SLIDING_ATTR);
    expect(slot.style.flex).toBe("0 0 0px");
    expect(slot.style.transition).toBe("none");
    expect(usePaneCloseSlideStore.getState().sliding).toBe(1);
    // 编辑器里的原生浏览器据此在滑动期间藏起。
    expect(isInsideSlidingPane(screen.getByTestId("editor-pane"))).toBe(true);

    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));
    expect(slot.style.flex).toBe(`0 0 ${CONTAINER_PX / 2}px`);
    expect(slot.style.transition).toContain(`${PANE_CLOSE_SLIDE_MS}ms`);

    act(() => vi.advanceTimersByTime(SLIDE_SETTLE_MS));
    expect(slot).not.toHaveAttribute(PANE_SLIDING_ATTR);
    expect(isInsideSlidingPane(screen.getByTestId("editor-pane"))).toBe(false);
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("toggleEditorPane 隐藏编辑器：从原尺寸滑出，结束后才藏起", () => {
    const { container } = render(<Harness />);
    act(() => void toggleEditorPane());
    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));
    act(() => vi.advanceTimersByTime(SLIDE_SETTLE_MS));
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);

    act(() => void toggleEditorPane());
    const slot = editorSlot(container);
    expect(slot).toHaveAttribute(PANE_SLIDING_ATTR);
    expect(slot).not.toHaveClass("hidden");
    expect(slot.style.flex).toBe(`0 0 ${CONTAINER_PX / 2}px`);

    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));
    expect(slot.style.flex).toBe("0 0 0px");
    expect(slot.style.transition).toContain(`${PANE_CLOSE_SLIDE_MS}ms`);

    act(() => vi.advanceTimersByTime(SLIDE_SETTLE_MS));
    expect(slot).toHaveClass("hidden");
    expect(slot).not.toHaveAttribute(PANE_SLIDING_ATTR);
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("滑入途中再点：原路滑回，不闪现、不残留滑动计数", () => {
    const { container } = render(<Harness />);
    act(() => void toggleEditorPane());
    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS));

    act(() => void toggleEditorPane());
    const slot = editorSlot(container);
    expect(slot).not.toHaveClass("hidden");
    expect(slot).toHaveAttribute(PANE_SLIDING_ATTR);
    expect(slot.style.flex).toBe("0 0 0px");
    expect(slot.style.transition).toContain(`${PANE_CLOSE_SLIDE_MS}ms`);

    act(() => vi.advanceTimersByTime(SLIDE_SETTLE_MS));
    expect(slot).toHaveClass("hidden");
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("起点帧里再点：直接藏起，不留滑动态", () => {
    const { container } = render(<Harness />);
    act(() => void toggleEditorPane());
    act(() => void toggleEditorPane());
    const slot = editorSlot(container);
    expect(slot).toHaveClass("hidden");
    expect(slot).not.toHaveAttribute(PANE_SLIDING_ATTR);
    act(() => vi.advanceTimersByTime(TWO_FRAMES_MS + SLIDE_SETTLE_MS));
    expect(usePaneCloseSlideStore.getState().sliding).toBe(0);
  });

  it("对话区在滑入全程铺满剩余空间，高度方向不受影响", () => {
    const { container } = render(<Harness />);
    act(() => void toggleEditorPane());
    const conversation = container.querySelector('[data-workspace-leaf="conversation"]');
    const conversationSlot = conversation?.parentElement?.parentElement as HTMLElement;
    expect(conversationSlot).toHaveClass("flex-1");
    expect(conversationSlot.style.height).toBe("");
    expect(conversationSlot.style.flex).toBe("");
  });
});
