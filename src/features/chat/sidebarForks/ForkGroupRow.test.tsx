import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { UndoToastHost } from "../../../shared/ui/UndoToast";
import { useUndoToastStore } from "../../../shared/ui/undoToastStore";
import { useQuestionStore } from "../master-slave/question/questionStore";
import { ForkGroupRow } from "./ForkGroupRow";
import { ForkReleaseToast } from "./ForkReleaseToast";
import { useForkExpandStore } from "./forkExpandStore";
import { useForkReleaseStore } from "./forkReleaseStore";
import { useForkMenuEntries } from "./forkMenuEntries";
import { FORK_KIDS_CLASS, FORK_PARENT_KID_HOVER_CLASS, FORK_RELEASE_TOAST_MS } from "./constants";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const startContextReferenceDrag = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/contextReferenceDrag", () => ({ startContextReferenceDrag }));

const PARENT: Thread = { id: "p", title: "原对话", createdAt: 0, updatedAt: 1 };
const KID: Thread = {
  id: "k",
  title: "分叉",
  createdAt: 0,
  updatedAt: 2,
  forkedFrom: { threadId: "p", anchorTurnId: "t", forkedAt: 2 },
};

function rowProps(activeThreadId: string | null = null) {
  return {
    activeThreadId,
    onSwitch: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
  };
}

function Harness({ threads, active = null }: { threads: Thread[]; active?: string | null }) {
  const released = useForkReleaseStore((s) => s.released);
  const kidParents = new Map(released.k ? [] : [["k", "p"]]);
  const extraMenuEntries = useForkMenuEntries(threads, kidParents, released);
  return (
    <>
      <ForkGroupRow
        unit={{ thread: PARENT, kids: released.k ? [] : [KID] }}
        rowProps={rowProps(active)}
        itemProps={{ extraMenuEntries }}
      />
      <ForkReleaseToast />
      <UndoToastHost />
    </>
  );
}

beforeEach(() => {
  useForkExpandStore.setState({ open: {} });
  useForkReleaseStore.setState({ released: {}, last: null });
  useUndoToastStore.setState({ current: null });
  useChatStore.setState({
    streamingByThread: {},
    completedUnreadThreadIds: [],
    interruptedThreadIds: [],
    segmentsByThread: {},
  });
});

describe("ForkGroupRow 展开 / 收起", () => {
  it("收起时行尾显示子对话数，并把子对话状态汇总到父行", () => {
    useChatStore.setState({ completedUnreadThreadIds: ["k"] });
    render(<Harness threads={[PARENT, KID]} />);
    expect(screen.getByTestId("sidebar-fork-count")).toHaveTextContent("1");
    expect(screen.queryByText("分叉")).toBeNull();
    expect(screen.getByTestId("activity-indicator")).toHaveAttribute("data-state", "unread");
    const tail = screen.getByTestId("sidebar-thread-tail");
    expect(tail.lastElementChild).toBe(screen.getByTestId("sidebar-fork-toggle"));
  });

  it("当前对话是子行时默认展开；展开后父行带子行悬停联动 class，子组带竖线", () => {
    render(<Harness threads={[PARENT, KID]} active="k" />);
    expect(screen.getByText("分叉")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-fork-count")).toBeNull();
    const parentRow = screen.getAllByTestId("sidebar-thread-item")[0];
    expect(parentRow).toHaveClass(FORK_PARENT_KID_HOVER_CLASS);
    expect(screen.getByTestId("sidebar-fork-group")).toHaveClass("group/fork");
    const kids = screen.getByTestId("sidebar-fork-kids");
    for (const cls of FORK_KIDS_CLASS.split(" ")) expect(kids).toHaveClass(cls);
    expect(kids).toHaveClass("has-[[data-fork-kid]:hover]:border-fg-subtle");
    expect(screen.getAllByTestId("sidebar-thread-item")[1]).toHaveAttribute("data-fork-kid");
  });

  it("普通行名下有待答记录（历史上自成一组）也不显示待确定角标", () => {
    useQuestionStore.setState({
      byMaster: {
        p: { questions: [], pendingCount: 2, loaded: true },
        k: { questions: [], pendingCount: 1, loaded: true },
      },
    });
    render(<Harness threads={[PARENT, KID]} active="k" />);
    expect(screen.queryByTestId("question-pending-button")).toBeNull();
  });

  it("点展开钮切换，不触发切换对话", () => {
    render(<Harness threads={[PARENT, KID]} />);
    fireEvent.click(screen.getByTestId("sidebar-fork-toggle"));
    expect(useForkExpandStore.getState().open.p).toBe(true);
    expect(screen.getByTestId("sidebar-fork-toggle")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("ForkGroupRow 释放（Q345）", () => {
  it("拖出分组：竖线变虚线，越过边界落下即释放，提示条可撤销", () => {
    vi.useFakeTimers();
    try {
      render(<Harness threads={[PARENT, KID]} active="k" />);
      fireEvent.pointerDown(screen.getByText("分叉").closest("button")!, {
        button: 0,
        clientX: 0,
        clientY: 0,
      });
      const options = startContextReferenceDrag.mock.calls.at(-1)?.[3];
      act(() => options.onDragStart());
      expect(screen.getByTestId("sidebar-fork-kids")).toHaveAttribute("data-leaving", "true");
      const candidate = options.resolveDropTarget(0, 40);
      expect(candidate.element).toBe(screen.getByTestId("sidebar-fork-release-line"));
      act(() => {
        candidate.drop();
        options.onDragEnd();
      });
      expect(useForkReleaseStore.getState().released).toEqual({ k: "p" });
      fireEvent.click(screen.getByText("sidebar.forkReleaseUndo"));
      expect(useForkReleaseStore.getState().released).toEqual({});
      expect(screen.queryByTestId("fork-release-toast")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("提示条到时自动消失", () => {
    vi.useFakeTimers();
    try {
      render(
        <>
          <ForkReleaseToast />
          <UndoToastHost />
        </>,
      );
      act(() => useForkReleaseStore.getState().release("k", "p"));
      expect(screen.getByTestId("fork-release-toast")).toBeTruthy();
      act(() => vi.advanceTimersByTime(FORK_RELEASE_TOAST_MS));
      expect(screen.queryByTestId("fork-release-toast")).toBeNull();
      expect(useForkReleaseStore.getState().released).toEqual({ k: "p" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("右键子行有「释放为独立对话」，父行没有", async () => {
    render(<Harness threads={[PARENT, KID]} active="k" />);
    const [parentRow, kidRow] = screen.getAllByTestId("sidebar-thread-item");
    fireEvent.contextMenu(parentRow, { clientX: 1, clientY: 1 });
    expect(screen.queryByRole("menuitem", { name: "sidebar.forkRelease" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.contextMenu(kidRow, { clientX: 1, clientY: 1 });
    fireEvent.click(screen.getByRole("menuitem", { name: "sidebar.forkRelease" }));
    await waitFor(() => expect(useForkReleaseStore.getState().released).toEqual({ k: "p" }));
  });
});
