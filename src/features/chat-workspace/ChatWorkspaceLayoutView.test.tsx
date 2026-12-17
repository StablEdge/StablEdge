import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatWorkspaceLayoutView } from "./ChatWorkspaceLayoutView";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  makeWorkspaceLeaf,
  type WorkspaceRenderNode,
} from "../../stores/workspaceLayoutTree";

vi.mock("../../components/Chat/ChatView", () => ({
  ChatView: () => <div data-testid="chat-view" />,
}));
vi.mock("./project-files", () => ({
  ProjectFilePanel: () => <div data-testid="project-file-panel" />,
}));
vi.mock("../../components/editor/EditorPaneSlot", () => ({
  EditorPaneSlot: ({ paneId }: { paneId: string }) => (
    <div data-testid="editor-pane" data-pane-id={paneId} />
  ),
  EditorWorkspaceEffects: () => <div data-testid="editor-effects" />,
}));
vi.mock("../plugin-workspace/PluginWorkspaceMountLayer", () => ({
  PluginWorkspaceLayoutSlot: () => <div data-testid="plugin-slot" />,
}));
vi.mock("../terminal-workspace/TerminalWorkspacePane", () => ({
  TerminalWorkspacePane: () => <div data-testid="terminal-pane" />,
}));
vi.mock("../chat-peek/ChatPeekLayer", () => ({ ChatPeekLayer: () => null }));
vi.mock("../chat-peek/chatPeekStore", () => ({
  useChatPeekStore: (selector: (state: { target: null }) => unknown) => selector({ target: null }),
}));
vi.mock("./layout-editor/LayoutEditorPage", () => ({
  LayoutEditorPage: () => <div data-testid="layout-editor-page" />,
}));

const { setSplitRatio, layoutState } = vi.hoisted(() => {
  const spy = vi.fn();
  return { setSplitRatio: spy, layoutState: { editorPaneIds: ["pane-a"], setSplitRatio: spy } };
});

vi.mock("../../stores/workspaceLayoutStore", () => {
  const store = (selector: (state: typeof layoutState) => unknown) => selector(layoutState);
  store.getState = () => layoutState;
  return { useWorkspaceLayoutStore: store };
});

const CONTAINER_WIDTH = 1000;

function renderLayout(root: WorkspaceRenderNode) {
  return render(
    <ChatWorkspaceLayoutView
      layout={{
        root,
        visibleRoot: root,
        hiddenPanes: { file: false, conversation: false, editor: false, terminal: false },
        filePanelHidden: false,
        conversationHidden: false,
        editorPanelHidden: false,
        terminalPanelHidden: false,
        expandedSidebarDockMinWidth: 0,
      }}
    />,
  );
}

describe("ChatWorkspaceLayoutView 拖拽分隔条", () => {
  let rectSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setSplitRatio.mockClear();
    // jsdom 不排版，分支容器量出来是 0 宽，拖拽逻辑会直接放弃。
    rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: CONTAINER_WIDTH,
      height: 800,
    } as DOMRect);
    Element.prototype.setPointerCapture = vi.fn();
  });

  afterEach(() => rectSpy.mockRestore());

  it("拖拽过程中不写布局 store，松手才提交一次", () => {
    const { container } = renderLayout({
      type: "split" as const,
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.5,
      path: [],
      children: [
        { type: "leaf" as const, leafId: "conversation" as const },
        { type: "leaf" as const, leafId: editorLeafId("pane-a") },
      ],
    });

    const branch = container.querySelector(".flex-row") as HTMLElement;
    const firstSlot = branch.firstElementChild as HTMLElement;
    const handle = container.querySelector(".cursor-col-resize") as HTMLElement;

    fireEvent.pointerDown(handle, { clientX: CONTAINER_WIDTH / 2 });
    for (const clientX of [520, 560, 600]) {
      act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX }));
      });
    }

    // 每一帧都要有视觉反馈，但一次 store 写入都不该发生：写进去会让整棵工作区树重渲、
    // 并把布局重新序列化进偏好，正是拖拽卡顿的来源。
    expect(firstSlot.style.flex).toBe("0 0 60%");
    expect(setSplitRatio).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup"));
    });
    expect(setSplitRatio).toHaveBeenCalledTimes(1);
    expect(setSplitRatio).toHaveBeenCalledWith([], 0.6);
  });

  it("只按下没拖动就松手不写入", () => {
    const { container } = renderLayout({
      type: "split" as const,
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.5,
      path: [],
      children: [
        { type: "leaf" as const, leafId: "conversation" as const },
        { type: "leaf" as const, leafId: editorLeafId("pane-a") },
      ],
    });

    fireEvent.pointerDown(container.querySelector(".cursor-col-resize") as HTMLElement, {
      clientX: 500,
    });
    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup"));
    });

    expect(setSplitRatio).not.toHaveBeenCalled();
  });

  it("非拖拽布局变化也会立即守住对话区最小宽度", () => {
    const { container } = renderLayout({
      type: "split" as const,
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.2,
      path: [],
      children: [
        { type: "leaf" as const, leafId: "conversation" as const },
        { type: "leaf" as const, leafId: editorLeafId("pane-a") },
      ],
    });

    const firstSlot = container.querySelector(".flex-row")?.firstElementChild as HTMLElement;
    expect(firstSlot.style.flex).toBe("0 0 54%");
    expect(setSplitRatio).not.toHaveBeenCalled();
  });
});

describe("ChatWorkspaceLayoutView", () => {
  it("renders the independent terminal leaf", () => {
    render(
      <ChatWorkspaceLayoutView
        layout={{
          root: makeWorkspaceLeaf("terminal"),
          visibleRoot: makeWorkspaceLeaf("terminal"),
          hiddenPanes: { file: true, conversation: true, editor: true, terminal: false },
          filePanelHidden: true,
          conversationHidden: true,
          editorPanelHidden: true,
          terminalPanelHidden: false,
          expandedSidebarDockMinWidth: 0,
        }}
      />,
    );
    expect(screen.getByTestId("terminal-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("editor-pane")).not.toBeInTheDocument();
  });

  it("直接渲染叶子并保留外框圆角与焦点作用域", () => {
    const editor = editorLeafId("pane-a");
    const root: WorkspaceRenderNode = {
      type: "split" as const,
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.25,
      path: [],
      children: [
        { type: "leaf" as const, leafId: "file" as const },
        {
          type: "split" as const,
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          path: [1],
          children: [
            { type: "leaf" as const, leafId: "conversation" as const },
            { type: "leaf" as const, leafId: editor },
          ],
        },
      ],
    };

    const { container } = render(
      <ChatWorkspaceLayoutView
        layout={{
          root,
          visibleRoot: root,
          hiddenPanes: { file: false, conversation: false, editor: false, terminal: false },
          filePanelHidden: false,
          conversationHidden: false,
          editorPanelHidden: false,
          terminalPanelHidden: false,
          expandedSidebarDockMinWidth: 0,
        }}
      />,
    );

    expect(container.firstElementChild).toHaveClass(
      "rounded-pane",
      "border-pane",
      "border-pane-border",
      "overflow-hidden",
    );
    expect(screen.getByTestId("project-file-panel").closest("[data-chat-pane]")).toHaveAttribute(
      "data-chat-pane",
      "file",
    );
    expect(screen.getByTestId("chat-view").closest("main")).toHaveClass(
      "workspace-pane",
      "bg-surface",
      "text-fg",
    );
    expect(screen.getByTestId("chat-view").closest("main")).toHaveAttribute(
      "data-workspace-pane-kind",
      "conversation",
    );
    expect(screen.getByTestId("chat-view").closest("[data-chat-pane]")).toHaveAttribute(
      "data-chat-pane",
      "conversation",
    );
    expect(screen.getByTestId("editor-pane").closest("[data-chat-pane]")).toHaveAttribute(
      "data-chat-pane",
      "editor",
    );
  });

  it("切换工作区显隐时保留其他工作区的组件实例", () => {
    const root: WorkspaceRenderNode = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.25,
      path: [],
      children: [
        { type: "leaf", leafId: "file" },
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          path: [1],
          children: [
            { type: "leaf", leafId: editorLeafId("pane-a") },
            { type: "leaf", leafId: "conversation" },
          ],
        },
      ],
    };
    const layout = {
      root,
      visibleRoot: root,
      hiddenPanes: { file: false, conversation: false, editor: false, terminal: true },
      filePanelHidden: false,
      conversationHidden: false,
      editorPanelHidden: false,
      terminalPanelHidden: true,
      expandedSidebarDockMinWidth: 0,
    };
    const { rerender } = render(<ChatWorkspaceLayoutView layout={layout} />);
    const fileBefore = screen.getByTestId("project-file-panel");
    const editorBefore = screen.getByTestId("editor-pane");
    const chatBefore = screen.getByTestId("chat-view");

    rerender(
      <ChatWorkspaceLayoutView
        layout={{
          ...layout,
          hiddenPanes: { ...layout.hiddenPanes, file: true },
          filePanelHidden: true,
        }}
      />,
    );

    expect(screen.getByTestId("project-file-panel")).toBe(fileBefore);
    expect(fileBefore.closest(".hidden")).not.toBeNull();
    expect(screen.getByTestId("editor-pane")).toBe(editorBefore);
    expect(screen.getByTestId("chat-view")).toBe(chatBefore);
  });

  it("编辑态在工作区上盖布局编辑页，真实分块保持挂载", () => {
    const editor = editorLeafId("pane-a");
    const root: WorkspaceRenderNode = {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.25,
      path: [],
      children: [
        { type: "leaf", leafId: "file" },
        {
          type: "split",
          direction: WORKSPACE_SPLIT_DIRECTION.ROW,
          ratio: 0.5,
          path: [1],
          children: [
            { type: "leaf", leafId: editor },
            { type: "leaf", leafId: "conversation" },
          ],
        },
      ],
    };
    const visibleRoot = root.children[1];
    const { rerender } = render(
      <ChatWorkspaceLayoutView
        editMode
        layout={{
          root,
          visibleRoot,
          hiddenPanes: { file: true, conversation: false, editor: false, terminal: true },
          filePanelHidden: true,
          conversationHidden: false,
          editorPanelHidden: false,
          terminalPanelHidden: true,
          expandedSidebarDockMinWidth: 0,
        }}
      />,
    );

    expect(screen.getByTestId("layout-editor-page")).toBeInTheDocument();
    const chatBefore = screen.getByTestId("chat-view");

    rerender(
      <ChatWorkspaceLayoutView
        layout={{
          root,
          visibleRoot,
          hiddenPanes: { file: true, conversation: false, editor: false, terminal: true },
          filePanelHidden: true,
          conversationHidden: false,
          editorPanelHidden: false,
          terminalPanelHidden: true,
          expandedSidebarDockMinWidth: 0,
        }}
      />,
    );
    expect(screen.queryByTestId("layout-editor-page")).not.toBeInTheDocument();
    expect(screen.getByTestId("chat-view")).toBe(chatBefore);
  });
});
