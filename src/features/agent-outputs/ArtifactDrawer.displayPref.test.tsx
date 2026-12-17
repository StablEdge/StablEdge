import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOutputRow } from "../../generated/commands";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./ArtifactListPanel", () => ({
  ArtifactListPanel: () => <div data-testid="artifact-panel" />,
}));
vi.mock("../chat/master-slave/question/QuestionPanel", () => ({
  QuestionPanel: ({ masterId }: { masterId: string }) => (
    <div data-testid="question-panel" data-master-id={masterId} />
  ),
}));
vi.mock("../chat/master-slave/question/useMasterPendingCount", () => ({
  useMasterPendingCount: () => 0,
}));
vi.mock("../chat/master-slave/question/QuestionPendingBadge", () => ({
  QuestionPendingCount: () => null,
}));
vi.mock("./useArtifactCard", () => ({
  useArtifactActions: () => ({
    busy: false,
    openWorkspace: vi.fn(),
    openDefault: vi.fn(),
    open: vi.fn(),
    reveal: vi.fn(),
    saveAs: vi.fn(),
  }),
}));

import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useThreadLinkStore } from "../chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../chat/master-slave/threadLinkApi";
import { ArtifactDrawer } from "./ArtifactDrawer";
import { PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR } from "./artifactDisplayPrefs";

const THREAD = "thread-1";

function row(id: string): AgentOutputRow {
  return {
    id,
    idempotency_key: id,
    workspace_uuid: null,
    thread_id: THREAD,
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
    created_at: 1,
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

function setSidebar(enabled: boolean) {
  useUiPreferences.setState({
    values: { [PREF_KEY_ARTIFACTS_SHOW_IN_SIDEBAR]: enabled ? "1" : "0" },
  });
}

describe("ArtifactDrawer ·「在右侧产物栏显示」开关", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
    useArtifactOutputStore.setState({
      panelOpen: false,
      panelOwner: null,
      pinned: false,
      panelFilter: "all",
      reminders: { peek: true, badge: true },
      unseenIds: ["a"],
      attentionTick: 0,
      items: [row("a")],
      panelHolds: 0,
      panelDocked: false,
      panelSection: "artifacts",
    });
    useThreadLinkStore.setState({ groups: {} });
  });

  it("缺省开启：有产物入口、角标和新产物小窗", () => {
    const { container } = render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.getByRole("button", { name: "button.label" })).toBeInTheDocument();
    expect(container.querySelector(".sd-artifact-entry-dot")).not.toBeNull();
    expect(screen.getByTestId("artifact-peek")).toHaveAttribute("aria-hidden", "false");
  });

  it("关掉后产物入口、角标、小窗都不渲染，窗口也不展开", () => {
    setSidebar(false);
    useArtifactOutputStore.setState({ panelOpen: true });
    const { container } = render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.queryByRole("button", { name: "button.label" })).toBeNull();
    expect(container.querySelector(".sd-artifact-entry-dot")).toBeNull();
    expect(screen.queryByTestId("artifact-peek")).toBeNull();
    expect(screen.queryByTestId("artifact-panel")).toBeNull();
  });

  it("关掉后主对话的「待确定」入口照旧，窗口只显示待确定", () => {
    setSidebar(false);
    useThreadLinkStore.setState({ groups: { [THREAD]: masterGroup(THREAD) } });
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "artifacts" });
    render(<ArtifactDrawer threadId={THREAD} />);

    expect(screen.getByTestId("question-entry")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "button.label" })).toBeNull();
    expect(screen.getByTestId("question-panel")).toHaveAttribute("data-master-id", THREAD);
    expect(screen.queryByTestId("artifact-panel")).toBeNull();
  });

  it("重新打开后入口立即回来", () => {
    setSidebar(false);
    render(<ArtifactDrawer threadId={THREAD} />);
    expect(screen.queryByRole("button", { name: "button.label" })).toBeNull();

    act(() => setSidebar(true));
    expect(screen.getByRole("button", { name: "button.label" })).toBeInTheDocument();
  });
});
