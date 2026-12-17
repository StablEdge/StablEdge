import { act, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useChatStore } from "../../../../stores/chatStore";
import type { ThreadStreamRuntime } from "../../../../stores/chatState";
import type { ThreadLinkGroup } from "../threadLinkApi";
import { useThreadLinkStore } from "../threadLinkStore";
import { usePendingStripStore } from "./pendingStrip";
import { PendingDecisionStrip } from "./PendingDecisionStrip";
import { QuestionPanel } from "./QuestionPanel";
import { useQuestionStore } from "./questionStore";
import { makeQuestion } from "./questionTestFixtures";
import { QUESTION_FILTER } from "./constants";

vi.mock("./questionApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./questionApi")>();
  return { ...actual, listenQuestionChanged: () => Promise.resolve(() => undefined) };
});
vi.mock("../../../peer-inbox/peerMessages", () => ({
  openPeerThread: vi.fn(() => Promise.resolve()),
}));
vi.mock("./useMasterPendingCount", () => ({
  useMasterPendingCount: (masterId: string) =>
    useQuestionStore((s) => s.byMaster[masterId]?.pendingCount ?? 0),
}));

const MASTER = "m";
const PENDING = makeQuestion({ id: "q1", source_thread_id: "s1", source_title: "从一" });
const ANSWERED = { ...PENDING, status: "answered" as const, answer_text: "好", revision: 2 };

function linkGroup(): ThreadLinkGroup {
  return {
    master_thread_id: MASTER,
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

function setQuestions(questions = [PENDING], pendingCount = 1) {
  act(() => {
    useQuestionStore.setState({
      byMaster: { [MASTER]: { questions, pendingCount, loaded: true } },
    });
  });
}

function setStreaming(on: boolean) {
  act(() => {
    useChatStore.setState({
      streamingByThread: on ? { [MASTER]: {} as ThreadStreamRuntime } : {},
    });
  });
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({
    threads: [{ id: "s1", title: "从一", createdAt: 1, updatedAt: 1, workspaceUuid: null }],
    streamingByThread: {},
  });
  useThreadLinkStore.setState({ groups: { [MASTER]: linkGroup() }, loaded: true, notice: null });
  usePendingStripStore.setState({ collapsed: {} });
  useQuestionStore.setState({
    byMaster: { [MASTER]: { questions: [PENDING], pendingCount: 1, loaded: true } },
    filterByMaster: {},
    notice: null,
    load: vi.fn(() => Promise.resolve()),
  });
});

describe("回答待确定问题后布局不跳", () => {
  it("待确定面板：答完的卡片留在原位只换状态，面板与卡片节点不重新挂载", () => {
    render(<QuestionPanel masterId={MASTER} />);
    const panel = screen.getByTestId("question-panel");
    const card = screen.getByTestId("question-card");
    const panelClass = panel.className;
    expect(card).toHaveAttribute("data-state", "pending");

    setQuestions([ANSWERED], 0);

    expect(screen.getByTestId("question-panel")).toBe(panel);
    expect(panel.className).toBe(panelClass);
    expect(screen.getByTestId("question-card")).toBe(card);
    expect(card).toHaveAttribute("data-state", "answered");
    expect(screen.queryByTestId("question-empty")).toBeNull();
  });

  it("切换筛选后才按新筛选重排：答完的问题不再留在「待回答」里", () => {
    render(<QuestionPanel masterId={MASTER} />);
    setQuestions([ANSWERED], 0);
    act(() => useQuestionStore.getState().setFilter(MASTER, QUESTION_FILTER.ANSWERED));
    act(() => useQuestionStore.getState().setFilter(MASTER, QUESTION_FILTER.PENDING));
    expect(screen.queryByTestId("question-card")).toBeNull();
    expect(screen.getByTestId("question-empty")).toBeInTheDocument();
  });

  it("输入框上方提示条：待答清零后隐身占位、节点不变，下一轮开始时才收起", () => {
    render(<PendingDecisionStrip threadId={MASTER} />);
    const strip = screen.getByTestId("pending-decision-strip");
    const stripClass = strip.className;

    setQuestions([ANSWERED], 0);
    expect(screen.getByTestId("pending-decision-strip")).toBe(strip);
    expect(strip).toHaveAttribute("data-reserved", "true");
    expect(strip).toHaveAttribute("aria-hidden", "true");
    expect(strip.className).toContain("invisible");
    // 占位时照清零前的件数排版；文字是单行截断，高度不变，布局 class 只多隐身。
    expect(strip).toHaveTextContent("1 件待确认");
    expect(strip.className.startsWith(stripClass.trim())).toBe(true);

    setStreaming(true);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });

  it("占位期间来了新问题：直接恢复显示同一节点", () => {
    render(<PendingDecisionStrip threadId={MASTER} />);
    const strip = screen.getByTestId("pending-decision-strip");
    setQuestions([ANSWERED], 0);
    setQuestions([ANSWERED, { ...PENDING, id: "q2", no: 2 }], 1);
    expect(screen.getByTestId("pending-decision-strip")).toBe(strip);
    expect(strip).not.toHaveAttribute("data-reserved");
    expect(strip.className).not.toContain("invisible");
  });

  it("打开时就没有待答：不占位", () => {
    setQuestions([ANSWERED], 0);
    render(<PendingDecisionStrip threadId={MASTER} />);
    expect(screen.queryByTestId("pending-decision-strip")).toBeNull();
  });
});
