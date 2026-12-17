import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ layout: "pinned" as "hide" | "header" | "pinned" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./drawerConstants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./drawerConstants")>();
  return {
    ...actual,
    // 判断函数都把布局当参数，只需换掉常量本身。
    get ARTIFACT_ENTRY_LAYOUT() {
      return flags.layout;
    },
  };
});
vi.mock("./ArtifactListPanel", () => ({
  ArtifactListPanel: () => <div data-testid="artifact-panel" />,
}));
vi.mock("../chat/layout-toolbar/ChatViewToolbar", () => ({
  ChatViewToolbar: ({ hidden }: { hidden: boolean }) =>
    hidden ? null : <div data-testid="chat-view-toolbar" />,
}));
vi.mock("../chat/master-slave/question/QuestionPanel", () => ({
  QuestionPanel: ({ masterId }: { masterId: string }) => (
    <div data-testid="question-panel" data-master-id={masterId} />
  ),
}));
vi.mock("../chat/master-slave/question/useMasterPendingCount", () => ({
  useMasterPendingCount: () => 3,
}));
vi.mock("../chat/master-slave/question/QuestionPendingBadge", () => ({
  QuestionPendingCount: ({ count }: { count: number }) =>
    count > 0 ? <span data-testid="question-pending-count">{count}</span> : null,
}));

import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useThreadLinkStore } from "../chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../chat/master-slave/threadLinkApi";
import { ArtifactDrawer } from "./ArtifactDrawer";
import {
  ARTIFACT_DRAWER_INSET_PX,
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_ENTRY_OPEN_TOP_PX,
  ARTIFACT_ENTRY_SIZE_PX,
} from "./drawerConstants";

const THREAD = "thread-1";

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

const questionEntry = () => screen.getByTestId("question-entry");
const artifactEntry = () => screen.getByTestId("artifact-entry");
const store = () => useArtifactOutputStore.getState();

const LAYOUTS = ["pinned", "header", "hide"] as const;
const px = (value: number) => `${value}px`;
const headerReserve = () => screen.queryByTestId("artifact-header-entry-reserve");

describe.each(LAYOUTS)("一级入口栏（ARTIFACT_ENTRY_LAYOUT=%s）", (layout) => {
  const showWhenOpen = layout !== "hide";
  beforeEach(() => {
    flags.layout = layout;
    useArtifactOutputStore.setState({
      panelOpen: false,
      panelOwner: null,
      pinned: false,
      panelSection: "artifacts",
      panelHolds: 0,
      panelDocked: false,
      unseenIds: [],
      items: [],
    });
    useThreadLinkStore.setState({ groups: { [THREAD]: masterGroup(THREAD) } });
  });

  it("[编辑器][待确定][产物] 同一栏：待确定在产物左边，带待答角标", () => {
    render(<ArtifactDrawer threadId={THREAD} />);
    const bar = screen.getByTestId("artifact-entry-bar");
    const buttons = within(bar).getAllByRole("button");
    expect(buttons.map((button) => button.dataset.testid)).toEqual([
      "question-entry",
      "artifact-entry",
    ]);
    expect(within(questionEntry()).getByTestId("question-pending-count")).toHaveTextContent("3");
  });

  it("两个按钮各开各的面板", () => {
    render(<ArtifactDrawer threadId={THREAD} />);
    fireEvent.click(questionEntry());
    expect(store().panelOpen).toBe(true);
    expect(screen.getByTestId("question-panel")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-drawer-title")).toHaveTextContent(
      "masterSlave.question.section.questions",
    );

    store().closePanel();
    fireEvent.click(artifactEntry());
    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("artifacts");
    expect(screen.getByTestId("artifact-panel")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-drawer-title")).toHaveTextContent("panel.title");
  });

  it("窗口展开后入口栏的显隐只由常量决定；可见时再点同一个收起、点另一个直接切换", () => {
    render(<ArtifactDrawer threadId={THREAD} />);
    fireEvent.click(questionEntry());
    const bar = screen.getByTestId("artifact-entry-bar");

    if (!showWhenOpen) {
      expect(bar).toHaveAttribute("data-hidden");
      expect(questionEntry()).toHaveAttribute("tabindex", "-1");
      expect(artifactEntry()).toHaveAttribute("tabindex", "-1");
      return;
    }

    expect(bar).not.toHaveAttribute("data-hidden");
    expect(questionEntry()).toHaveAttribute("aria-pressed", "true");
    expect(artifactEntry()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(artifactEntry());
    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("artifacts");
    expect(screen.getByTestId("artifact-panel")).toBeInTheDocument();
    expect(artifactEntry()).toHaveAttribute("aria-pressed", "true");
    expect(questionEntry()).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(questionEntry());
    expect(store().panelSection).toBe("questions");
    expect(screen.getByTestId("question-panel")).toBeInTheDocument();

    fireEvent.click(questionEntry());
    expect(store().panelOpen).toBe(false);
  });

  it("展开后入口栏、编辑器开关与窗口的摆法随布局变化", () => {
    render(<ArtifactDrawer threadId={THREAD} />);
    expect(screen.getByTestId("chat-view-toolbar")).toBeInTheDocument();
    fireEvent.click(artifactEntry());
    const bar = screen.getByTestId("artifact-entry-bar");
    const drawerTop = parseFloat(screen.getByRole("dialog").style.top);

    if (layout === "pinned") {
      // 入口栏留在原位，窗口顶边让到入口栏底边之下，标题栏不再为它预留宽度。
      expect(bar.style.top).toBe(px(ARTIFACT_ENTRY_OFFSET_PX));
      expect(bar.style.right).toBe(px(ARTIFACT_ENTRY_OFFSET_PX));
      expect(drawerTop).toBeGreaterThanOrEqual(ARTIFACT_ENTRY_OFFSET_PX + ARTIFACT_ENTRY_SIZE_PX);
      expect(screen.getByTestId("chat-view-toolbar")).toBeInTheDocument();
      expect(headerReserve()).toBeNull();
    } else if (layout === "header") {
      expect(bar.style.top).toBe(px(ARTIFACT_ENTRY_OPEN_TOP_PX));
      expect(drawerTop).toBe(ARTIFACT_DRAWER_INSET_PX);
      expect(screen.queryByTestId("chat-view-toolbar")).toBeNull();
      expect(headerReserve()).not.toBeNull();
    } else {
      expect(bar).toHaveAttribute("data-hidden");
      expect(drawerTop).toBe(ARTIFACT_DRAWER_INSET_PX);
      expect(screen.queryByTestId("chat-view-toolbar")).toBeNull();
      expect(headerReserve()).toBeNull();
    }
  });

  it("非主对话不显示「待确定」入口", () => {
    useThreadLinkStore.setState({ groups: {} });
    render(<ArtifactDrawer threadId={THREAD} />);
    expect(screen.queryByTestId("question-entry")).toBeNull();
    expect(artifactEntry()).toBeInTheDocument();
  });
});
