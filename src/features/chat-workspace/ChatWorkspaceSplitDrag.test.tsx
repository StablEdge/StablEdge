import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatWorkspaceLayoutView } from "./ChatWorkspaceLayoutView";
import {
  WORKSPACE_SPLIT_DIRECTION,
  editorLeafId,
  type WorkspaceRenderBranch,
} from "../../stores/workspaceLayoutTree";

vi.mock("../../components/Chat/ChatView", () => ({ ChatView: () => <div /> }));
vi.mock("./project-files", () => ({ ProjectFilePanel: () => <div /> }));
vi.mock("../../components/editor/EditorPaneSlot", () => ({
  EditorPaneSlot: () => <div />,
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
  useChatPeekStore: (selector: (state: { target: null }) => unknown) => selector({ target: null }),
}));
vi.mock("./layout-editor/LayoutEditorPage", () => ({ LayoutEditorPage: () => null }));

const { setSplitRatio, setSplitRatios, layoutState } = vi.hoisted(() => {
  const single = vi.fn();
  const batch = vi.fn();
  return {
    setSplitRatio: single,
    setSplitRatios: batch,
    layoutState: { editorPaneIds: ["pane-a"], setSplitRatio: single, setSplitRatios: batch },
  };
});

vi.mock("../../stores/workspaceLayoutStore", () => {
  const store = (selector: (state: typeof layoutState) => unknown) => selector(layoutState);
  store.getState = () => layoutState;
  return { useWorkspaceLayoutStore: store };
});

/** jsdom 不排版：所有元素都量成这么宽，足够宽到内层分支的显示比例不被最小宽度改写。 */
const WIDTH = 2000;

/** 文件 400 | 对话 800 | 编辑器 800。 */
const root: WorkspaceRenderBranch = {
  type: "split",
  direction: WORKSPACE_SPLIT_DIRECTION.ROW,
  ratio: 0.2,
  path: [],
  children: [
    { type: "leaf", leafId: "file" },
    {
      type: "split",
      direction: WORKSPACE_SPLIT_DIRECTION.ROW,
      ratio: 0.5,
      path: [1],
      children: [
        { type: "leaf", leafId: "conversation" },
        { type: "leaf", leafId: editorLeafId("pane-a") },
      ],
    },
  ],
};

function renderThreeColumns() {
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
  const [outer, inner] = Array.from(container.querySelectorAll<HTMLElement>(".flex-row"));
  const [leftHandle, rightHandle] = Array.from(
    container.querySelectorAll<HTMLElement>(".cursor-col-resize"),
  );
  return {
    outerFirst: outer.firstElementChild as HTMLElement,
    innerFirst: inner.firstElementChild as HTMLElement,
    leftHandle,
    rightHandle,
  };
}

const flexPercent = (el: HTMLElement) => Number.parseFloat(el.style.flex.split(" ")[2]) / 100;

function drag(handle: HTMLElement, fromX: number, toX: number) {
  fireEvent.pointerDown(handle, { clientX: fromX });
  act(() => {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: toX }));
  });
}

function release() {
  act(() => {
    window.dispatchEvent(new MouseEvent("pointerup"));
  });
}

describe("三栏分隔条拖拽（0038）", () => {
  let rectSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setSplitRatio.mockClear();
    setSplitRatios.mockClear();
    rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: WIDTH,
      height: 800,
    } as DOMRect);
    Element.prototype.setPointerCapture = vi.fn();
  });

  afterEach(() => rectSpy.mockRestore());

  it("拖左侧分隔条：拖拽中右栏像素已保持不变，松手一次性提交两个比例", () => {
    const { outerFirst, innerFirst, leftHandle } = renderThreeColumns();
    drag(leftHandle, 400, 600);

    const outerRatio = flexPercent(outerFirst);
    const innerRatio = flexPercent(innerFirst);
    expect(outerRatio).toBeCloseTo(0.3);
    expect((1 - innerRatio) * (1 - outerRatio) * WIDTH).toBeCloseTo(800);
    expect(setSplitRatio).not.toHaveBeenCalled();
    expect(setSplitRatios).not.toHaveBeenCalled();

    release();
    expect(setSplitRatio).not.toHaveBeenCalled();
    expect(setSplitRatios).toHaveBeenCalledTimes(1);
    const [updates] = setSplitRatios.mock.calls[0] as [{ path: number[]; ratio: number }[]];
    expect(updates.map((u) => u.path)).toEqual([[], [1]]);
    expect(updates[0].ratio).toBeCloseTo(0.3);
    expect(updates[1].ratio).toBeCloseTo(600 / 1400);
    // 松手后预览清掉，内层回到 store 下发的比例（此处 mock 不回写，故回到原值）。
    expect(flexPercent(innerFirst)).toBeCloseTo(0.5);
  });

  it("拖右侧分隔条：保持原行为，只提交内层比例，外层不动", () => {
    const { outerFirst, innerFirst, rightHandle } = renderThreeColumns();
    drag(rightHandle, 1000, 1200);

    expect(flexPercent(outerFirst)).toBeCloseTo(0.2);
    expect(flexPercent(innerFirst)).toBeCloseTo(0.6);
    release();
    expect(setSplitRatios).not.toHaveBeenCalled();
    expect(setSplitRatio).toHaveBeenCalledTimes(1);
    expect(setSplitRatio).toHaveBeenCalledWith([1], 0.6);
  });

  it("拖左侧分隔条越过中栏最小宽度时被截住", () => {
    const { outerFirst, innerFirst, leftHandle } = renderThreeColumns();
    drag(leftHandle, 400, 1500);

    const outerRatio = flexPercent(outerFirst);
    const rest = (1 - outerRatio) * WIDTH;
    expect(flexPercent(innerFirst) * rest).toBeCloseTo(540);
    expect((1 - flexPercent(innerFirst)) * rest).toBeCloseTo(800);
    release();
  });
});
