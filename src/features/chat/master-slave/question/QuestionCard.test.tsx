import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const copyText = vi.fn((_text: string) => Promise.resolve(true));
vi.mock("../../../../components/Chat/messageText", () => ({
  copyText: (text: string) => copyText(text),
}));
const revealInThread = vi.fn((_target: unknown) => Promise.resolve(false));
vi.mock("./questionReveal", () => ({
  revealInThread: (target: unknown) => revealInThread(target),
}));

const { QuestionCard } = await import("./QuestionCard");
const { useQuestionStore } = await import("./questionStore");
const { makeMirror, makeQuestion } = await import("./questionTestFixtures");
const { resetQuestionBatchForTests, useQuestionBatchStore } = await import("./questionBatch");
const { QUESTION_DELIVERY_MAX_ATTEMPTS } = await import("./constants");

const retry = vi.fn((_question: unknown) => Promise.resolve(true));
const answer = vi.fn((_question: unknown, _draft: unknown) => Promise.resolve(true));

describe("QuestionCard", () => {
  beforeEach(() => {
    copyText.mockClear();
    revealInThread.mockClear();
    retry.mockClear();
    answer.mockClear();
    useQuestionStore.setState({ drafts: {}, retry, answer });
    resetQuestionBatchForTests();
  });

  it("传入卡片镜像时不渲染（没有可作答的表单）", () => {
    const { container } = render(<QuestionCard question={makeMirror()} />);
    expect(container).toBeEmptyDOMElement();
    const card = makeMirror({ source_kind: "agent_card", card_kind: "credential" });
    render(<QuestionCard question={card} />);
    expect(screen.queryByTestId("question-card")).toBeNull();
  });

  it("批量提交后的逐条反馈：转交说明、没提交的原因与你填的内容", () => {
    useQuestionBatchStore.setState({
      feedback: {
        tq_1: {
          kind: "failed",
          messageKey: "masterSlave.question.batch.changed",
          answer: "先备份",
        },
        tq_2: { kind: "handedOff" },
      },
    });
    render(<QuestionCard question={makeQuestion()} />);
    const failed = screen.getByTestId("question-batch-failed");
    expect(failed).toHaveTextContent("masterSlave.question.batch.changed");
    expect(failed).toHaveTextContent("masterSlave.question.batch.yourAnswer");
    fireEvent.click(screen.getByRole("button", { name: "masterSlave.question.action.copy" }));
    expect(copyText).toHaveBeenCalledWith("先备份");
    render(<QuestionCard question={makeQuestion({ id: "tq_2", status: "answered" })} />);
    expect(screen.getByTestId("question-batch-handed-off")).toBeInTheDocument();
  });

  it("回传失败：可重试，也可复制回答", async () => {
    const question = makeQuestion({
      status: "answered",
      answer_option: "先备份",
      answer_text: "用 pg_dump",
      delivery_attempts: QUESTION_DELIVERY_MAX_ATTEMPTS,
    });
    render(<QuestionCard question={question} />);
    expect(screen.getByTestId("question-card")).toHaveAttribute("data-state", "failed");
    expect(screen.getByTestId("question-delivery-failed")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "masterSlave.question.action.retry" }));
    expect(retry).toHaveBeenCalledWith(question);

    fireEvent.click(screen.getByRole("button", { name: "masterSlave.question.action.copy" }));
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText.mock.calls[0][0]).toContain("先备份");
    expect(copyText.mock.calls[0][0]).toContain("用 pg_dump");
    expect(
      await screen.findByRole("button", { name: "masterSlave.question.action.copied" }),
    ).toBeInTheDocument();
  });

  it("没到重试上限时只显示等待回传，不显示失败", () => {
    render(<QuestionCard question={makeQuestion({ status: "answered", answer_text: "好" })} />);
    expect(screen.queryByTestId("question-delivery-failed")).toBeNull();
    expect(screen.getByText("masterSlave.question.card.waitingDelivery")).toBeInTheDocument();
  });

  it("出处定位失败时降级展开摘录", async () => {
    render(<QuestionCard question={makeQuestion({ source_excerpt: "原文摘录" })} />);
    expect(screen.queryByTestId("question-source-gone")).toBeNull();
    fireEvent.click(screen.getByTestId("question-source-link"));
    expect(revealInThread).toHaveBeenCalledWith({
      threadId: "m",
      segmentId: "seg-m-3",
      turnId: "turn-assistant-1",
      seqNo: 3,
    });
    expect(await screen.findByTestId("question-source-gone")).toHaveTextContent("原文摘录");
  });

  it("来源标注：用户记的不可点；Agent 提的可点并跳回提问那一段", () => {
    const { unmount } = render(<QuestionCard question={makeQuestion()} />);
    expect(screen.queryByTestId("question-source-from")).toBeNull();
    unmount();
    render(
      <QuestionCard
        question={makeQuestion({ source_kind: "agent_card", source_thread_id: "m" })}
      />,
    );
    fireEvent.click(screen.getByTestId("question-source-from"));
    expect(revealInThread).toHaveBeenCalledWith({
      threadId: "m",
      segmentId: "seg-m-3",
      turnId: "turn-assistant-1",
      seqNo: 3,
    });
  });

  it("出处定位成功时不显示降级提示", async () => {
    revealInThread.mockResolvedValueOnce(true);
    render(<QuestionCard question={makeQuestion()} />);
    fireEvent.click(screen.getByTestId("question-source-link"));
    await waitFor(() => expect(revealInThread).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.queryByTestId("question-source-gone")).toBeNull();
  });

  it("选项和说明都为空时不能提交，选了选项就能提交", () => {
    const question = makeQuestion({ options: ["先备份", "直接迁移"] });
    render(<QuestionCard question={question} />);
    const submit = screen.getByRole("button", { name: "masterSlave.question.action.answer" });
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByTestId("question-note-toggle"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: "直接迁移" }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(answer).toHaveBeenCalledWith(question, { option: "直接迁移", text: "   " });
  });

  it("没有选项时只写说明也能提交", () => {
    render(<QuestionCard question={makeQuestion()} />);
    const submit = screen.getByRole("button", { name: "masterSlave.question.action.answer" });
    expect(screen.queryByTestId("question-note-toggle")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "要备份" } });
    expect(submit).toBeEnabled();
  });

  it("有选项时补充说明默认收起，点开才出输入框；已有说明则直接展开", () => {
    const question = makeQuestion({ options: ["先备份", "直接迁移"] });
    const { unmount } = render(<QuestionCard question={question} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByTestId("question-note-toggle"));
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    expect(screen.queryByTestId("question-note-toggle")).toBeNull();
    unmount();
    useQuestionStore.setState({ drafts: { [question.id]: { option: null, text: "先问运维" } } });
    render(<QuestionCard question={question} />);
    expect(screen.getByRole("textbox")).toHaveValue("先问运维");
  });

  it("填了内容卡头出「已填」；禁用的「回答」是浅底灰字而不是半透明", () => {
    const question = makeQuestion({ options: ["先备份", "直接迁移"] });
    render(<QuestionCard question={question} />);
    const submit = screen.getByRole("button", { name: "masterSlave.question.action.answer" });
    expect(submit.className).toContain("disabled:bg-chat-inset");
    expect(submit.className).toContain("disabled:opacity-100");
    expect(screen.queryByTestId("question-filled-tag")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "先备份" }));
    expect(screen.getByTestId("question-filled-tag")).toBeInTheDocument();
  });

  it("批量提交中，已填的卡暂时不能编辑，没填的不受影响", () => {
    const filled = makeQuestion({ id: "tq_1" });
    const empty = makeQuestion({ id: "tq_2", no: 2 });
    useQuestionStore.setState({ drafts: { tq_1: { option: null, text: "先备份" } } });
    useQuestionBatchStore.setState({ submittingByMaster: { [filled.master_thread_id]: true } });
    render(<QuestionCard question={filled} />);
    render(<QuestionCard question={empty} />);
    const [first, second] = screen.getAllByRole("textbox");
    expect(first).toBeDisabled();
    expect(second).toBeEnabled();
  });
});
