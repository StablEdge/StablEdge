import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}|${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("./cardHandoff", () => ({
  waitingCardOf: (question: { id: string }) =>
    question.id === "q2" ? { threadId: "m", cardId: "ask-1", segment: { id: "seg" } } : null,
  handOffToCard: () => Promise.resolve(true),
}));

const { BatchAnswerBar } = await import("./BatchAnswerBar");
const { useQuestionStore } = await import("./questionStore");
const { resetQuestionBatchForTests, useQuestionBatchStore } = await import("./questionBatch");
const { useChatStore } = await import("../../../../stores/chatStore");
const { makeQuestion } = await import("./questionTestFixtures");
const { composeAnswerBody } = await import("./questionModel");

const q1 = makeQuestion({ id: "q1", no: 1 });
const q2 = makeQuestion({ id: "q2", no: 2, source_kind: "agent_card", via_card_id: "ask-1" });
const q3 = makeQuestion({ id: "q3", no: 3, answer_to_thread_id: "s" });

const DRAFTS = {
  q1: { option: "先备份", text: "用 pg_dump" },
  q2: { option: null, text: "周四" },
  q3: { option: null, text: "带上" },
} as const;

/** 只给 `filled` 里的问题写草稿：填了就算进批量。 */
function seed(filled: (keyof typeof DRAFTS)[]) {
  useQuestionStore.setState({
    byMaster: { m: { questions: [q1, q2, q3], pendingCount: 3, loaded: true } },
    drafts: Object.fromEntries(filled.map((id) => [id, { ...DRAFTS[id] }])),
  });
}

describe("BatchAnswerBar", () => {
  beforeEach(() => {
    resetQuestionBatchForTests();
    useChatStore.setState({
      threads: [
        { id: "m", title: "主对话", createdAt: 1, updatedAt: 1, workspaceUuid: null },
        { id: "s", title: "子对话甲", createdAt: 1, updatedAt: 1, workspaceUuid: null },
      ],
    });
  });

  it("没有已填时仍占一行，只显示提示、不放按钮", () => {
    seed([]);
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByTestId("question-batch-bar")).toBeInTheDocument();
    expect(screen.getByTestId("question-batch-hint")).toHaveTextContent(
      "masterSlave.question.batch.emptyHint",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("填了就算进已填，按列表顺序计数", () => {
    seed(["q3"]);
    const { rerender } = render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByText('masterSlave.question.batch.filled|{"count":1}')).toBeInTheDocument();
    act(() =>
      useQuestionStore.setState((s) => ({ drafts: { ...s.drafts, q1: { ...DRAFTS.q1 } } })),
    );
    rerender(<BatchAnswerBar masterId="m" />);
    expect(screen.getByText('masterSlave.question.batch.filled|{"count":2}')).toBeInTheDocument();
    act(() =>
      useQuestionStore.setState((s) => ({
        drafts: { ...s.drafts, q1: { option: null, text: "  " }, q3: { option: null, text: "" } },
      })),
    );
    rerender(<BatchAnswerBar masterId="m" />);
    expect(screen.getByTestId("question-batch-hint")).toBeInTheDocument();
  });

  it("显示已填数；预览按目标对话分段，正文与 composeAnswerBody 一致", () => {
    seed(["q1", "q2", "q3"]);
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByText('masterSlave.question.batch.filled|{"count":3}')).toBeInTheDocument();
    const preview = screen.getByRole("button", { name: /masterSlave\.question\.batch\.preview/ });
    expect(preview).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(preview);
    const sections = screen.getAllByTestId("question-batch-preview-section");
    expect(sections).toHaveLength(2);
    const mainBody = composeAnswerBody([
      { ...q1, answer_option: "先备份", answer_text: "用 pg_dump" },
    ]);
    expect(sections[0]).toHaveTextContent(
      'masterSlave.question.batch.previewTarget|{"title":"主对话"}',
    );
    expect(sections[0].textContent).toContain(mainBody);
    expect(sections[0]).toHaveTextContent(
      'masterSlave.question.batch.previewHandoff|{"nos":"Q-2"}',
    );
    expect(sections[1]).toHaveTextContent('{"title":"子对话甲"}');
    expect(sections[1].textContent).toContain("Q-3：带上");
  });

  it("点一起提交调用 submitBatch；提交中按钮禁用", () => {
    seed(["q1"]);
    const submitBatch = vi.fn((_masterId: string) => Promise.resolve());
    useQuestionBatchStore.setState({ submitBatch });
    const { rerender } = render(<BatchAnswerBar masterId="m" />);
    const submit = screen.getByRole("button", { name: /masterSlave\.question\.batch\.submit/ });
    fireEvent.click(submit);
    expect(submitBatch).toHaveBeenCalledWith("m");
    act(() => useQuestionBatchStore.setState({ submittingByMaster: { m: true } }));
    rerender(<BatchAnswerBar masterId="m" />);
    expect(screen.getByRole("button", { name: /batch\.submit/ })).toBeDisabled();
  });

  it("不设条数上限：已填再多也能一起提交，不提示上限", () => {
    const many = Array.from({ length: 21 }, (_, i) => makeQuestion({ id: `x${i}`, no: i + 1 }));
    useQuestionStore.setState({
      byMaster: { m: { questions: many, pendingCount: many.length, loaded: true } },
      drafts: Object.fromEntries(many.map((q) => [q.id, { option: null, text: "好" }])),
    });
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByText('masterSlave.question.batch.filled|{"count":21}')).toBeInTheDocument();
    expect(screen.queryByText(/batch\.max/)).toBeNull();
    expect(screen.getByRole("button", { name: /batch\.submit/ })).toBeEnabled();
  });

  it("预览在批量条下展开，限高后可滚动", () => {
    seed(["q1"]);
    render(<BatchAnswerBar masterId="m" />);
    fireEvent.click(screen.getByRole("button", { name: /batch\.preview/ }));
    const bar = screen.getByTestId("question-batch-bar");
    const preview = screen.getByTestId("question-batch-preview");
    expect(bar.lastElementChild).toBe(preview);
    expect(preview.className).toContain("max-h-60");
    expect(preview.className).toContain("overflow-y-auto");
  });

  it("全部交上时显示汇总；汇总到期后（已填已清空）回到提示行", () => {
    seed([]);
    useQuestionBatchStore.setState({ summaryByMaster: { m: { ok: 3, failed: 0 } } });
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByRole("status")).toHaveTextContent(
      'masterSlave.question.batch.summaryOk|{"count":3}',
    );
    act(() => useQuestionBatchStore.setState({ summaryByMaster: { m: undefined } }));
    expect(screen.getByTestId("question-batch-hint")).toBeInTheDocument();
  });

  it("有没交上的：顶部显示「N 条没提交」，提交按钮改成重试，点了再提交剩下的", () => {
    seed(["q1", "q3"]);
    const submitBatch = vi.fn((_masterId: string) => Promise.resolve());
    useQuestionBatchStore.setState({ submitBatch, summaryByMaster: { m: { ok: 20, failed: 2 } } });
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.getByTestId("question-batch-summary")).toHaveTextContent(
      'masterSlave.question.batch.summary|{"ok":20,"failed":2}',
    );
    const retry = screen.getByTestId("question-batch-submit");
    expect(retry).toHaveTextContent('masterSlave.question.batch.retry|{"count":2}');
    fireEvent.click(retry);
    expect(submitBatch).toHaveBeenCalledWith("m");
  });

  it("没交上的都已出列（如被作废）时不再提示重试，回到提示行", () => {
    seed([]);
    useQuestionBatchStore.setState({ summaryByMaster: { m: { ok: 20, failed: 1 } } });
    render(<BatchAnswerBar masterId="m" />);
    expect(screen.queryByTestId("question-batch-summary")).toBeNull();
    expect(screen.getByTestId("question-batch-hint")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
