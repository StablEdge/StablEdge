import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOutputRow } from "../../generated/commands";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}|${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("./ArtifactListPanel", () => ({
  ArtifactListPanel: () => <div data-testid="artifact-panel" />,
}));
vi.mock("../chat/master-slave/question/QuestionPanel", () => ({
  QuestionPanel: () => <div data-testid="question-panel" />,
}));
vi.mock("../chat/layout-toolbar/ChatViewToolbar", () => ({
  ChatViewToolbar: () => null,
}));
vi.mock("../chat/master-slave/question/useMasterPendingCount", async () => {
  const { useQuestionStore } = await import("../chat/master-slave/question/questionStore");
  return {
    useMasterPendingCount: (masterId: string) =>
      useQuestionStore((s) => s.byMaster[masterId]?.pendingCount ?? 0),
  };
});

import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useChatStore } from "../../stores/chatStore";
import { useQuestionStore } from "../chat/master-slave/question/questionStore";
import { makeQuestion } from "../chat/master-slave/question/questionTestFixtures";
import type { KnownThreadQuestion } from "../chat/master-slave/question/questionApi";
import { useThreadLinkStore } from "../chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../chat/master-slave/threadLinkApi";
import { ArtifactDrawer } from "./ArtifactDrawer";
import { ARTIFACT_ENTRY_BUMP_CLASS, ARTIFACT_NEW_QUESTION_NOTICE_MS } from "./drawerConstants";

const M = "m";
const SHAKE = "sd-artifact-shake";

function row(id: string): AgentOutputRow {
  return {
    id,
    idempotency_key: id,
    workspace_uuid: null,
    thread_id: M,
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

function group(): ThreadLinkGroup {
  return {
    master_thread_id: M,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: [
      {
        thread_id: "s1",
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

function setPending(questions: KnownThreadQuestion[]) {
  const pendingCount = questions.filter((q) => q.status === "pending").length;
  useQuestionStore.setState({ byMaster: { [M]: { questions, pendingCount, loaded: true } } });
}

const slaveQuestion = (id: string, createdAt: number) =>
  makeQuestion({
    id,
    source_kind: "slave_agent",
    source_thread_id: "s1",
    source_title: "协作一",
    created_at_ms: createdAt,
  });

const store = () => useArtifactOutputStore.getState();
const questionIcon = () => screen.getByTestId("question-entry-icon");
const artifactIcon = () => screen.getByTestId("artifact-entry-icon");
const notice = () => screen.queryByTestId("artifact-new-question-notice");
const arriveArtifact = (id: string) => act(() => void store().upsert(row(id)));
const arriveQuestion = (questions: KnownThreadQuestion[]) => act(() => setPending(questions));

beforeEach(() => {
  useArtifactOutputStore.setState({
    panelOpen: false,
    panelOwner: null,
    pinned: false,
    panelFilter: "all",
    panelSection: "artifacts",
    reminders: { peek: false, badge: true },
    unseenIds: [],
    notifiedIds: [],
    attentionTick: 0,
    items: [],
    panelHolds: 0,
    panelDocked: false,
  });
  useThreadLinkStore.setState({ groups: { [M]: group() } });
  useChatStore.setState({ threads: [] });
  useQuestionStore.setState({ load: vi.fn(() => Promise.resolve()) });
  setPending([slaveQuestion("q1", 1)]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("新内容到达：不自动打开、不自动切换", () => {
  it("面板关着时新产物、新问题到达后仍关着", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(store().panelOpen).toBe(false);
    expect(store().panelSection).toBe("artifacts");
  });

  it("开着待确定时来新产物仍停在待确定；开着产物时来新问题仍停在产物", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "questions" });
    const view = render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    expect(store().panelSection).toBe("questions");
    expect(screen.getByTestId("question-panel")).toBeInTheDocument();
    view.unmount();

    act(() => useArtifactOutputStore.setState({ panelSection: "artifacts" }));
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("artifacts");
    expect(screen.getByTestId("artifact-panel")).toBeInTheDocument();
  });
});

describe("场景①：待确定面板开着，来了新产物", () => {
  it("只在「产物」按钮亮蓝点并轻跳，面板里不提示", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "questions" });
    const { container } = render(<ArtifactDrawer threadId={M} />);
    expect(artifactIcon().className).not.toContain(SHAKE);

    arriveArtifact("a");
    const entry = screen.getByTestId("artifact-entry");
    expect(entry.querySelector(".sd-artifact-entry-dot")).not.toBeNull();
    expect(artifactIcon().className).toContain(SHAKE);
    expect(questionIcon().className).not.toContain(SHAKE);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("status")).toBeNull();
    expect(dialog.querySelector(".sd-artifact-entry-dot")).toBeNull();
    expect(container.querySelector("[data-testid='artifact-new-question-notice']")).toBeNull();
  });

  it("产物面板正开着时不亮蓝点", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "artifacts" });
    render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    expect(screen.getByTestId("artifact-entry").querySelector(".sd-artifact-entry-dot")).toBeNull();
  });
});

describe("场景②：产物面板开着，来了新问题", () => {
  beforeEach(() => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "artifacts" });
  });

  it("待确定数字 +1 并轻跳，标题栏下出现带来源的横条", () => {
    render(<ArtifactDrawer threadId={M} />);
    expect(notice()).toBeNull();
    expect(questionIcon().className).not.toContain(SHAKE);

    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(within(screen.getByTestId("question-entry")).getByText("2")).toBeInTheDocument();
    expect(questionIcon().className).toContain(SHAKE);
    expect(notice()).toHaveTextContent("masterSlave.question.newNotice.text");
    expect(notice()).toHaveTextContent("协作一");
    expect(notice()).toHaveTextContent("masterSlave.question.newNotice.action");
  });

  it("点横条切到待确定，横条随之消失", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    fireEvent.click(notice() as HTMLElement);
    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("questions");
    expect(screen.getByTestId("question-panel")).toBeInTheDocument();
    expect(notice()).toBeNull();
  });

  it("不理会时到时自动消失，再来新问题重新出现", () => {
    vi.useFakeTimers();
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    act(() => vi.advanceTimersByTime(ARTIFACT_NEW_QUESTION_NOTICE_MS - 1));
    expect(notice()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(notice()).toBeNull();
    expect(store().panelSection).toBe("artifacts");

    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2), slaveQuestion("q3", 3)]);
    expect(notice()).not.toBeNull();
  });

  it("待答数减少（答掉一条）不弹横条也不跳", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestion([]);
    expect(notice()).toBeNull();
    expect(questionIcon().className).not.toContain(SHAKE);
  });
});

describe("场景③：两个面板都关着，两种都来了", () => {
  it("两个按钮各自提醒，不打开面板", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(artifactIcon().className).toContain(SHAKE);
    expect(questionIcon().className).toContain(SHAKE);
    expect(
      screen.getByTestId("artifact-entry").querySelector(".sd-artifact-entry-dot"),
    ).not.toBeNull();
    expect(within(screen.getByTestId("question-entry")).getByText("2")).toBeInTheDocument();
    expect(store().panelOpen).toBe(false);
  });
});

describe("减少动态效果", () => {
  it("轻跳类带 reduce-motion:animate-none（index.css 的 prefers-reduced-motion 里同样关掉）", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    arriveQuestion([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(ARTIFACT_ENTRY_BUMP_CLASS).toContain("reduce-motion:animate-none");
    expect(artifactIcon()).toHaveClass("reduce-motion:animate-none");
    expect(questionIcon()).toHaveClass("reduce-motion:animate-none");
  });
});
