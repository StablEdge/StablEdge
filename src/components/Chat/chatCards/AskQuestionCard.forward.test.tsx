import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { AskQuestionCard } from "./AskQuestionCard";

vi.mock("../../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(() => Promise.resolve({ untimed_card_categories: [] })),
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

const BASE = {
  questionId: "q1",
  question: "要哪种？",
  options: [{ label: "A" }, { label: "B" }],
  timeoutCategory: "ask_user",
};

describe("失效提问卡改作新消息发送", () => {
  it("可转发时失效卡仍能选择，并以「作为新消息发送」提交", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AskQuestionCard {...BASE} answerExpired canForwardExpired onSubmit={onSubmit} />);

    expect(screen.getByText("提问已失效")).toBeInTheDocument();
    expect(screen.getByText(/回答会作为一条新消息发给 AI/)).toBeInTheDocument();
    const send = screen.getByRole("button", { name: /作为新消息发送/ });
    expect(send).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "B" }));
    await user.click(send);
    expect(onSubmit).toHaveBeenCalledWith(
      "q1",
      JSON.stringify({ answers: [{ question_id: "q1", selected: ["B"], free_text: "" }] }),
    );
  });

  it("不可转发时失效卡保持锁定", () => {
    render(<AskQuestionCard {...BASE} answerExpired onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "A" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /作为新消息发送/ })).not.toBeInTheDocument();
  });

  it("已转发的卡显示所选回答与状态词「已转为消息」", () => {
    render(
      <AskQuestionCard
        {...BASE}
        answerExpired
        answerForwarded
        canForwardExpired
        answer={JSON.stringify({
          answers: [{ question_id: "q1", selected: ["A"], free_text: "" }],
        })}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已转为消息")).toBeInTheDocument();
    expect(screen.getByText(/你的回答已作为一条新消息发出/)).toBeInTheDocument();
    const option = screen.getByRole("button", { name: "A" });
    expect(option).toBeDisabled();
    expect(option).toHaveAttribute("aria-pressed", "true");
  });
});
