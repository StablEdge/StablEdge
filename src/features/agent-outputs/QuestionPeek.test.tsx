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
vi.mock("../chat/layout-toolbar/ChatViewToolbar", () => ({
  ChatViewToolbar: () => null,
}));
vi.mock("../chat/master-slave/question/questionApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../chat/master-slave/question/questionApi")>();
  return { ...actual, listenQuestionChanged: () => Promise.resolve(() => undefined) };
});
vi.mock("../peer-inbox/peerMessages", () => ({
  openPeerThread: vi.fn(() => Promise.resolve()),
}));

import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useChatStore } from "../../stores/chatStore";
import { QUESTION_FOCUS_HIGHLIGHT_MS } from "../chat/master-slave/question/constants";
import { useQuestionFocusStore } from "../chat/master-slave/question/questionFocus";
import { useQuestionStore } from "../chat/master-slave/question/questionStore";
import { makeQuestion } from "../chat/master-slave/question/questionTestFixtures";
import type { KnownThreadQuestion } from "../chat/master-slave/question/questionApi";
import { useThreadLinkStore } from "../chat/master-slave/threadLinkStore";
import type { ThreadLinkGroup } from "../chat/master-slave/threadLinkApi";
import { ArtifactDrawer } from "./ArtifactDrawer";

const M = "m";
const PEEK_TITLE = "masterSlave.question.peek.title";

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

function setQuestions(questions: KnownThreadQuestion[]) {
  const pendingCount = questions.filter((q) => q.status === "pending").length;
  useQuestionStore.setState({ byMaster: { [M]: { questions, pendingCount, loaded: true } } });
}

const slaveQuestion = (id: string, createdAt: number, title = `问题${id}`) =>
  makeQuestion({
    id,
    title,
    body: "",
    no: createdAt,
    source_kind: "slave_agent",
    source_thread_id: "s1",
    source_title: "协作一",
    created_at_ms: createdAt,
  });

const store = () => useArtifactOutputStore.getState();
const questionPeek = () => screen.getByTestId("question-peek");
const isShown = (el: HTMLElement) => !el.className.includes("is-hidden");
const questionPeekShown = () => {
  const el = screen.queryByTestId("question-peek");
  return el !== null && isShown(el);
};
const arriveQuestions = (questions: KnownThreadQuestion[]) => act(() => setQuestions(questions));
const arriveArtifact = (id: string) => act(() => void store().upsert(row(id)));
const scrollIntoView = vi.fn();

beforeEach(() => {
  useArtifactOutputStore.setState({
    panelOpen: false,
    panelOwner: null,
    pinned: false,
    panelFilter: "all",
    panelSection: "artifacts",
    reminders: { peek: true, badge: true },
    unseenIds: [],
    notifiedIds: [],
    attentionTick: 0,
    items: [],
    panelHolds: 0,
    panelDocked: false,
  });
  useThreadLinkStore.setState({ groups: { [M]: group() } });
  useChatStore.setState({ threads: [] });
  useQuestionStore.setState({ load: vi.fn(() => Promise.resolve()), filterByMaster: {} });
  useQuestionFocusStore.setState({ focusedId: null, seq: 0 });
  setQuestions([slaveQuestion("q1", 1)]);
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("待确定新问题小窗", () => {
  it("收起时来新问题弹出小窗：标题 + 数字，行含问题标题与来源", () => {
    render(<ArtifactDrawer threadId={M} />);
    expect(questionPeekShown()).toBe(false);

    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2, "要不要上线")]);
    expect(questionPeekShown()).toBe(true);
    const peek = questionPeek();
    expect(within(peek).getByText(PEEK_TITLE)).toBeInTheDocument();
    expect(peek).toHaveAttribute("aria-label", expect.stringContaining('"count":1'));
    const rows = peek.querySelectorAll("[data-question-peek-row]");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("要不要上线");
    expect(rows[0]).toHaveTextContent("协作一");
  });

  it("点一行：打开待确定并定位高亮那张卡，到时熄灭", async () => {
    vi.useFakeTimers();
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    const target = questionPeek().querySelector("[data-question-peek-row='q2']") as HTMLElement;
    fireEvent.click(target);

    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("questions");
    await act(async () => {
      await Promise.resolve();
    });
    const card = document.querySelector("[data-question-id='q2']") as HTMLElement;
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute("data-focused");
    expect(card.className).toContain("ring-focus");
    expect(document.querySelector("[data-question-id='q1']")).not.toHaveAttribute("data-focused");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    act(() => vi.advanceTimersByTime(QUESTION_FOCUS_HIGHLIGHT_MS));
    expect(card).not.toHaveAttribute("data-focused");
  });

  it("筛选停在已作废时点行会切回待答，卡片才能显示", () => {
    useQuestionStore.setState({ filterByMaster: { [M]: "void" } });
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    fireEvent.click(questionPeek().querySelector("[data-question-peek-row='q2']") as HTMLElement);
    expect(useQuestionStore.getState().filterByMaster[M]).toBe("pending");
    expect(document.querySelector("[data-question-id='q2']")).not.toBeNull();
  });

  it("展开按钮打开待确定；关闭按钮关掉小窗", () => {
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    fireEvent.click(
      within(questionPeek()).getByRole("button", { name: "masterSlave.question.peek.dismissAll" }),
    );
    expect(questionPeekShown()).toBe(false);
    expect(store().panelOpen).toBe(false);

    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2), slaveQuestion("q3", 3)]);
    expect(questionPeekShown()).toBe(true);
    expect(questionPeek().querySelectorAll("[data-question-peek-row]")).toHaveLength(1);
    fireEvent.click(
      within(questionPeek()).getByRole("button", { name: "masterSlave.question.peek.expand" }),
    );
    expect(store().panelOpen).toBe(true);
    expect(store().panelSection).toBe("questions");
    expect(questionPeekShown()).toBe(false);
  });

  it("两个小窗同时出现：待确定在上、产物在下，各自独立，提纲让位按总高度", () => {
    const { container } = render(<ArtifactDrawer threadId={M} />);
    arriveArtifact("a");
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    const qPeek = questionPeek();
    const aPeek = screen.getByTestId("artifact-peek");
    expect(isShown(qPeek) && isShown(aPeek)).toBe(true);
    expect(qPeek).not.toBe(aPeek);
    expect(qPeek.contains(aPeek) || aPeek.contains(qPeek)).toBe(false);
    expect(qPeek.compareDocumentPosition(aPeek) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const qTop = parseFloat(qPeek.style.top);
    const aTop = parseFloat(aPeek.style.top);
    expect(aTop).toBeGreaterThan(qTop);
    // 让位变量写在抽屉的父节点（这里就是 container）上。
    const reserve = parseFloat(
      (container as HTMLElement).style.getPropertyValue("--artifact-peek-reserve"),
    );
    expect(reserve).toBeGreaterThan(aTop);
  });
});

describe("待确定新问题小窗：不弹的情况", () => {
  it("任一面板开着都不弹", () => {
    for (const section of ["questions", "artifacts"] as const) {
      useArtifactOutputStore.setState({ panelOpen: true, panelSection: section });
      setQuestions([slaveQuestion("q1", 1)]);
      const view = render(<ArtifactDrawer threadId={M} />);
      arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
      expect(questionPeekShown()).toBe(false);
      expect(store().panelSection).toBe(section);
      view.unmount();
    }
  });

  it("面板开着时来的问题，收起后也不补弹", () => {
    useArtifactOutputStore.setState({ panelOpen: true, panelSection: "artifacts" });
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    act(() => store().closePanel());
    expect(questionPeekShown()).toBe(false);
  });

  it("关掉小窗提醒时不弹", () => {
    useArtifactOutputStore.setState({ reminders: { peek: false, badge: true } });
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(questionPeekShown()).toBe(false);
  });

  it("挂载时已有的问题、问题表首次读到的问题都不弹", () => {
    setQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    const view = render(<ArtifactDrawer threadId={M} />);
    expect(questionPeekShown()).toBe(false);
    view.unmount();

    useQuestionStore.setState({ byMaster: {} });
    render(<ArtifactDrawer threadId={M} />);
    arriveQuestions([slaveQuestion("q1", 1), slaveQuestion("q2", 2)]);
    expect(questionPeekShown()).toBe(false);
  });

  it("非主从对话没有问题小窗", () => {
    useThreadLinkStore.setState({ groups: {} });
    useQuestionStore.setState({ byMaster: {} });
    render(<ArtifactDrawer threadId="plain" />);
    expect(screen.queryByTestId("question-peek")).toBeNull();
    arriveArtifact("a");
    expect(screen.queryByTestId("question-peek")).toBeNull();
  });
});
