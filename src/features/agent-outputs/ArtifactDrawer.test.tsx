import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOutputRow } from "../../generated/commands";

const openWorkspace = vi.fn();
const openDefault = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./ArtifactListPanel", () => ({
  ArtifactListPanel: ({
    canDock,
    hideWindowButtons,
  }: {
    canDock: boolean;
    hideWindowButtons?: boolean;
  }) => (
    <div
      data-testid="artifact-panel"
      data-can-dock={String(canDock)}
      data-hide-window-buttons={String(Boolean(hideWindowButtons))}
    />
  ),
}));
vi.mock("../chat/master-slave/question/QuestionPanel", () => ({
  QuestionPanel: ({ masterId }: { masterId: string }) => (
    <div data-testid="question-panel" data-master-id={masterId} />
  ),
}));
const pendingCount = vi.fn((_masterId: string) => 0);
vi.mock("../chat/master-slave/question/useMasterPendingCount", () => ({
  useMasterPendingCount: (masterId: string) => pendingCount(masterId),
}));
vi.mock("../chat/master-slave/question/QuestionPendingBadge", () => ({
  QuestionPendingCount: ({ count }: { count: number }) =>
    count > 0 ? <span data-testid="question-pending-count">{count}</span> : null,
}));
vi.mock("./useArtifactCard", () => ({
  useArtifactActions: () => ({
    busy: false,
    openWorkspace,
    openDefault,
    open: vi.fn(),
    reveal: vi.fn(),
    saveAs: vi.fn(),
  }),
}));

import { STORAGE_KEY } from "../../platform/storage";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { ArtifactDrawer } from "./ArtifactDrawer";
import { ArtifactPanelOwnerProvider } from "./artifactPanelOwner";
import { useThreadLinkStore } from "../chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../chat/master-slave/threadLinkApi";
import { ARTIFACT_DRAWER_FLOATING_BOTTOM_PX } from "./drawerConstants";
import { ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX } from "./drawerSizing";

const THREAD = "thread-1";

function row(id: string, threadId = THREAD, createdAt = 1): AgentOutputRow {
  return {
    id,
    idempotency_key: id,
    workspace_uuid: null,
    thread_id: threadId,
    turn_id: "turn",
    stream_id: "stream",
    tool_call_id: id,
    file_name: `${id}.md`,
    stored_path: `D:/out/${id}.md`,
    file_size: 1,
    mime_type: "text/markdown",
    title: id,
    description: "",
    source: "generated",
    primary: true,
    created_at: createdAt,
  };
}

function masterGroup(masterId: string): ThreadLinkGroup {
  return {
    master_thread_id: masterId,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: [
      {
        thread_id: "slave-1",
        workspace_uuid: null,
        sort_order: 0,
        created_at_ms: 1,
        cross_workspace: false,
        report_state: null,
        report_seq: 0,
        report_at_ms: null,
      },
    ],
  };
}

function peek() {
  // 隐藏时小窗带 inert，不在无障碍树里，按 testid 取。
  return screen.getByTestId("artifact-peek");
}

describe("ArtifactDrawer", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1);
    openWorkspace.mockClear();
    openDefault.mockClear();
    useArtifactOutputStore.setState({
      panelOpen: false,
      panelOwner: null,
      pinned: false,
      panelFilter: "all",
      reminders: { peek: true, badge: true },
      unseenIds: [],
      attentionTick: 0,
      items: [],
      panelHolds: 0,
      panelDocked: false,
      panelSection: "artifacts",
    });
    useThreadLinkStore.setState({ groups: {} });
    pendingCount.mockReset();
    pendingCount.mockReturnValue(0);
  });

  it("非主对话没有「待确定」入口，窗口只有产物面板，标题是产物", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "questions" });
    useThreadLinkStore.setState({ groups: { other: masterGroup("other") } });
    render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByTestId("question-entry")).toBeNull();
    expect(screen.queryByTestId("question-panel")).toBeNull();
    expect(screen.getByTestId("artifact-drawer-title")).toHaveTextContent("panel.title");
    expect(screen.getByRole("button", { name: "action.close" })).toBeInTheDocument();
  });

  it("主对话的「待确定」是一级入口、带待答角标；窗口里没有分段，标题随面板变", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "questions" });
    useThreadLinkStore.setState({ groups: { [THREAD]: masterGroup(THREAD) } });
    pendingCount.mockReturnValue(2);
    render(<ArtifactDrawer threadId={THREAD} />);

    const entry = screen.getByTestId("question-entry");
    expect(within(entry).getByTestId("question-pending-count")).toHaveTextContent("2");
    expect(pendingCount).toHaveBeenCalledWith(THREAD);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByTestId("artifact-drawer-title")).toHaveTextContent(
      "masterSlave.question.section.questions",
    );
    expect(screen.getByTestId("question-panel")).toHaveAttribute("data-master-id", THREAD);
    expect(screen.queryByTestId("artifact-panel")).toBeNull();
  });

  it("点幽灵入口展开窗口，入口栏常驻原位并显示按下态（其余布局见 ArtifactEntryBar.test）", () => {
    render(<ArtifactDrawer threadId={THREAD} />);
    fireEvent.click(screen.getByRole("button", { name: "button.label" }));

    expect(useArtifactOutputStore.getState().panelOpen).toBe(true);
    expect(screen.getByRole("dialog", { hidden: true })).toHaveAttribute("aria-hidden", "false");
    const entry = screen.getByRole("button", { name: "button.label" });
    expect(entry).toHaveAttribute("tabindex", "0");
    expect(entry).toHaveAttribute("aria-pressed", "true");
  });

  it("分屏时只在点开的那一栏展开，另一栏仍是入口", () => {
    render(
      <>
        <div data-testid="pane-a">
          <ArtifactPanelOwnerProvider value="group-a">
            <ArtifactDrawer threadId={THREAD} />
          </ArtifactPanelOwnerProvider>
        </div>
        <div data-testid="pane-b">
          <ArtifactPanelOwnerProvider value="group-b">
            <ArtifactDrawer threadId="thread-2" />
          </ArtifactPanelOwnerProvider>
        </div>
      </>,
    );
    const paneA = within(screen.getByTestId("pane-a"));
    const paneB = within(screen.getByTestId("pane-b"));
    fireEvent.click(paneA.getByRole("button", { name: "button.label" }));

    expect(useArtifactOutputStore.getState().panelOwner).toBe("group-a");
    expect(paneA.getByRole("dialog", { hidden: true })).toHaveAttribute("aria-hidden", "false");
    expect(paneB.getByRole("dialog", { hidden: true })).toHaveAttribute("aria-hidden", "true");
    expect(paneB.queryByTestId("artifact-panel")).toBeNull();
    expect(paneB.getByRole("button", { name: "button.label" })).toHaveAttribute("tabindex", "0");
  });

  it("浮层窗口底边与输入框底边对齐，不再让出整个输入区", () => {
    useArtifactOutputStore.setState({ panelOpen: true });
    render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.getByRole("dialog").style.bottom).toBe(`${ARTIFACT_DRAWER_FLOATING_BOTTOM_PX}px`);
  });

  it("有没看过的产物且角标开着时入口亮点，关掉角标就不亮", () => {
    useArtifactOutputStore.setState({ unseenIds: ["a"], items: [row("a")] });
    const { container } = render(<ArtifactDrawer threadId={THREAD} />);
    expect(container.querySelector(".sd-artifact-entry-dot")).not.toBeNull();

    act(() => useArtifactOutputStore.setState({ reminders: { peek: true, badge: false } }));
    expect(container.querySelector(".sd-artifact-entry-dot")).toBeNull();
  });

  it("点抽屉外部或按 Esc 收起", () => {
    useArtifactOutputStore.setState({ panelOpen: true });
    render(<ArtifactDrawer threadId={THREAD} />);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useArtifactOutputStore.getState().panelOpen).toBe(false);

    act(() => useArtifactOutputStore.setState({ panelOpen: true }));
    fireEvent.pointerDown(document.body);
    expect(useArtifactOutputStore.getState().panelOpen).toBe(false);
  });

  it("菜单持有面板时点外部不收起", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelHolds: 1 });
    render(<ArtifactDrawer threadId={THREAD} />);
    fireEvent.pointerDown(document.body);
    expect(useArtifactOutputStore.getState().panelOpen).toBe(true);
  });

  it("固定且常驻时点外部、按 Esc 都不收起，并记住固定状态", () => {
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX);
    try {
      useArtifactOutputStore.setState({ panelOpen: true });
      act(() => useArtifactOutputStore.getState().togglePinned());
      render(<ArtifactDrawer threadId={THREAD} />);
      expect(useArtifactOutputStore.getState().panelDocked).toBe(true);

      fireEvent.pointerDown(document.body);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(useArtifactOutputStore.getState().panelOpen).toBe(true);
      expect(localStorage.getItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1)).toBe("1");

      act(() => useArtifactOutputStore.getState().togglePinned());
      expect(localStorage.getItem(STORAGE_KEY.SE_ARTIFACT_DRAWER_PINNED_V1)).toBeNull();
    } finally {
      width.mockRestore();
    }
  });

  it("固定但对话区太窄退回浮层时，按浮层处理：点外部收起", () => {
    useArtifactOutputStore.setState({ panelOpen: true, pinned: true });
    render(<ArtifactDrawer threadId={THREAD} />);

    fireEvent.pointerDown(document.body);
    expect(useArtifactOutputStore.getState().panelOpen).toBe(false);
    expect(useArtifactOutputStore.getState().pinned).toBe(true);
  });

  it("对话区太窄时告诉窗口不能常驻，固定偏好保留", () => {
    // jsdom 里没有布局，对话区宽度为 0，必然窄于常驻下限。
    useArtifactOutputStore.setState({ panelOpen: true, pinned: true });
    render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-can-dock", "false");
    expect(screen.getByTestId("artifact-drawer")).not.toHaveAttribute("data-artifact-docked");
    expect(useArtifactOutputStore.getState().pinned).toBe(true);
  });

  it("收起小窗只列本对话没看过的产物，新的在上", () => {
    useArtifactOutputStore.setState({
      unseenIds: ["b", "other", "a"],
      items: [row("b", THREAD, 3), row("other", "thread-2", 2), row("a", THREAD, 1)],
    });
    render(<ArtifactDrawer threadId={THREAD} />);

    const rows = within(peek()).getAllByRole("button", { name: /^(a|b)$/ });
    expect(rows.map((element) => element.getAttribute("aria-label"))).toEqual(["b", "a"]);
    expect(peek()).toHaveAttribute("aria-hidden", "false");
  });

  it("点小窗的行打开文件并移除，× 只移除，✕ 清空", () => {
    useArtifactOutputStore.setState({
      unseenIds: ["c", "b", "a"],
      items: [row("c", THREAD, 3), row("b", THREAD, 2), row("a", THREAD, 1)],
    });
    render(<ArtifactDrawer threadId={THREAD} />);

    fireEvent.click(within(peek()).getByRole("button", { name: "c" }));
    // 小窗的行按「默认打开方式」设置打开，不再固定进工作区。
    expect(openDefault).toHaveBeenCalledTimes(1);
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["b", "a"]);

    const rowB = within(peek()).getByRole("button", { name: "b" });
    fireEvent.click(within(rowB).getByRole("button", { name: "peek.dismissOne" }));
    expect(openDefault).toHaveBeenCalledTimes(1);
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["a"]);

    fireEvent.click(within(peek()).getByRole("button", { name: "peek.dismissAll" }));
    expect(useArtifactOutputStore.getState().unseenIds).toEqual([]);
    expect(peek()).toHaveAttribute("aria-hidden", "true");
  });

  it("⤢ 展开大窗口并切到本对话，呼吸灯保留", () => {
    useArtifactOutputStore.setState({ unseenIds: ["a"], items: [row("a")] });
    render(<ArtifactDrawer threadId={THREAD} />);

    fireEvent.click(within(peek()).getByRole("button", { name: "peek.expand" }));
    expect(useArtifactOutputStore.getState().panelOpen).toBe(true);
    expect(useArtifactOutputStore.getState().panelFilter).toBe("thread");
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["a"]);
    expect(peek()).toHaveAttribute("aria-hidden", "true");
  });

  it("关掉「弹出小窗」后不显示小窗", () => {
    useArtifactOutputStore.setState({
      unseenIds: ["a"],
      items: [row("a")],
      reminders: { peek: false, badge: true },
    });
    render(<ArtifactDrawer threadId={THREAD} />);
    expect(peek()).toHaveAttribute("aria-hidden", "true");
  });

  it("两种提醒都关掉时来了新产物，入口摇一下", () => {
    const { container } = render(<ArtifactDrawer threadId={THREAD} />);
    expect(container.querySelector(".sd-artifact-shake")).toBeNull();

    act(() => useArtifactOutputStore.setState({ attentionTick: 1 }));
    expect(container.querySelector(".sd-artifact-shake")).not.toBeNull();
  });
});
