import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && "n" in params ? `${key}#${String(params.n)}` : key,
  }),
}));
const revealMirror = vi.fn((_target: unknown) => Promise.resolve(false));
vi.mock("./mirrorReveal", () => ({
  revealMirror: (target: unknown) => revealMirror(target),
}));
vi.mock("./questionReveal", () => ({
  revealInThread: () => Promise.resolve(true),
}));

const { QuestionTimeline } = await import("./QuestionTimeline");
const { useQuestionStore } = await import("./questionStore");
const { useChatStore } = await import("../../../../stores/chatStore");
const { makeMirror, makeQuestion } = await import("./questionTestFixtures");

const CARD_KINDS = [
  { card_kind: "confirm", source_kind: "agent_confirm", title: "shell_execute" },
  { card_kind: "credential", source_kind: "agent_card", title: "credential" },
  { card_kind: "secret_env", source_kind: "agent_card", title: "secret_env" },
  { card_kind: "login_state", source_kind: "agent_card", title: "login_state" },
  { card_kind: "share", source_kind: "agent_card", title: "share_confirm" },
] as const;

describe("QuestionTimeline", () => {
  beforeEach(() => {
    revealMirror.mockClear();
    useQuestionStore.setState({ drafts: {} });
    useChatStore.setState({ streamingByThread: {} });
  });

  it("最新一组展开、其余收起；点组头可展开", () => {
    render(
      <QuestionTimeline
        masterId="m"
        questions={[
          makeQuestion({ id: "old", source_turn_no: 1, created_at_ms: 10 }),
          makeQuestion({ id: "new", source_turn_no: 2, created_at_ms: 20 }),
        ]}
      />,
    );
    const groups = screen.getAllByTestId("timeline-group");
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute("data-expanded");
    expect(groups[1]).not.toHaveAttribute("data-expanded");
    expect(within(groups[0]).getByText("masterSlave.question.timeline.turn#2")).toBeInTheDocument();
    expect(screen.getAllByTestId("question-card")).toHaveLength(1);
    const toggle = within(groups[1]).getByRole("button", { expanded: false });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("question-card")).toHaveLength(2);
  });

  it("最新一轮在流式中时组头标进行中", () => {
    useChatStore.setState({ streamingByThread: { m: { turnId: "t", streamId: "s" } } });
    render(<QuestionTimeline masterId="m" questions={[makeQuestion({ source_turn_no: 4 })]} />);
    expect(screen.getByText("masterSlave.question.timeline.turnLive#4")).toBeInTheDocument();
  });

  it.each(CARD_KINDS)("镜像 %o：单行、没有输入框与作答按钮、没有勾选框", (kind) => {
    render(<QuestionTimeline masterId="m" questions={[makeMirror({ ...kind })]} />);
    const row = screen.getByTestId("mirror-row");
    expect(row).toHaveAttribute("data-state", "pending");
    expect(screen.queryByTestId("question-card")).toBeNull();
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("input")).toBeNull();
    expect(screen.queryByText("masterSlave.question.action.answer")).toBeNull();
    expect(screen.queryByText("masterSlave.question.action.void")).toBeNull();
    expect(screen.queryByTestId("question-select")).toBeNull();
    fireEvent.click(within(row).getByTestId("mirror-locate"));
    expect(revealMirror).toHaveBeenCalledTimes(1);
  });

  it("镜像行定位找不到原卡时展开摘录", async () => {
    render(<QuestionTimeline masterId="m" questions={[makeMirror()]} />);
    expect(screen.getByTestId("mirror-locate")).toHaveAttribute(
      "aria-label",
      "masterSlave.question.mirror.action.handle",
    );
    fireEvent.click(screen.getByTestId("mirror-locate"));
    expect(await screen.findByTestId("mirror-source-gone")).toHaveTextContent("运行单元测试");
  });

  it("已结束的镜像：定位按钮写「定位到卡片」，状态取结局", () => {
    render(
      <QuestionTimeline
        masterId="m"
        questions={[makeMirror({ status: "delivered", answer_option: "approved" })]}
      />,
    );
    expect(screen.getByTestId("mirror-row")).toHaveAttribute("data-state", "approved");
    expect(screen.getByTestId("mirror-locate")).toHaveAttribute(
      "aria-label",
      "masterSlave.question.mirror.action.locate",
    );
    expect(screen.getByText("masterSlave.question.mirror.state.approved")).toBeInTheDocument();
  });

  it("问题卡没有勾选框：填了内容卡头出「已填」，清空就消失", () => {
    render(<QuestionTimeline masterId="m" questions={[makeQuestion()]} />);
    expect(screen.queryByTestId("question-select")).toBeNull();
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    expect(screen.queryByTestId("question-filled-tag")).toBeNull();
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "先备份" } });
    expect(screen.getByTestId("question-filled-tag")).toHaveTextContent(
      "masterSlave.question.batch.filledTag",
    );
    fireEvent.change(field, { target: { value: "  " } });
    expect(screen.queryByTestId("question-filled-tag")).toBeNull();
  });

  it("组头计数后带一条细线，卡片直接放在组里不再包勾选列", () => {
    render(<QuestionTimeline masterId="m" questions={[makeQuestion()]} />);
    const group = screen.getByTestId("timeline-group");
    const toggle = within(group).getByRole("button", { expanded: true });
    expect(toggle.lastElementChild).toHaveAttribute("aria-hidden");
    expect(toggle.lastElementChild?.className).toContain("h-px");
    const card = screen.getByTestId("question-card");
    expect(card.parentElement?.parentElement).toBe(group);
  });
});
