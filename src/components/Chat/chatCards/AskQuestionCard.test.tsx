import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { AskQuestionCard } from "./AskQuestionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const OPTIONS = [{ label: "选项 A" }, { label: "选项 B", description: "第二个" }];

describe("AskQuestionCard", () => {
  it("待选择、已选择、已回答和已失效四态使用中性语义样式", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        onSubmit={vi.fn()}
      />,
    );

    const option = screen.getByRole("button", { name: "选项 A" });
    const submit = screen.getByRole("button", { name: /提交/ });
    // 雾块：层次只靠底色，选中只铺主色浅底，全程不描边。
    expect(container.firstElementChild).toHaveClass("rounded-chat-block", "bg-chat-block");
    expect(option).toHaveClass("bg-chat-inset");
    // 只有单选圈 / 勾选框本身保留细边，卡片与选项都不描边。
    expect(container.firstElementChild?.className).not.toMatch(/\bborder\b/);
    expect(option.className).not.toMatch(/\bborder\b/);
    // 等待中卡头不挂「待确认」（12-01）：只看按钮和倒计时。
    expect(screen.queryByText("待确认")).toBeNull();
    expect(container.querySelector("[data-decision-status]")).toHaveAttribute(
      "data-decision-status",
      "waiting",
    );
    expect(submit).toBeDisabled();

    await user.click(option);
    expect(option).toHaveClass("bg-chat-selected");
    expect(option).not.toHaveClass("bg-chat-inset");
    expect(submit).toBeEnabled();

    rerender(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        answer="选项 A"
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已回答")).toBeInTheDocument();
    expect(option).toBeDisabled();
    expect(option).toHaveClass("bg-chat-selected");
    expect(screen.queryByRole("button", { name: /提交/ })).not.toBeInTheDocument();

    rerender(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        answerExpired
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("提问已失效")).toBeInTheDocument();
    expect(option).toBeDisabled();
    expect(container.innerHTML).not.toMatch(/violet-|zinc-|dark:/);
  });

  it("多选时把所有选中项一次提交", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByText("可多选")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "要哪种风格？" })).toHaveAttribute(
      "aria-multiselectable",
      "true",
    );
    await userEvent.click(screen.getByText("选项 A"));
    await userEvent.click(screen.getByText("选项 B"));
    expect(screen.getByRole("button", { name: "选项 A" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: /提交/ }));

    const [questionId, answer] = onSubmit.mock.calls[0];
    expect(questionId).toBe("q1");
    expect(JSON.parse(answer)).toEqual({
      answers: [
        {
          question_id: "q1",
          selected: ["选项 A", "选项 B"],
          free_text: "",
        },
      ],
    });
  });

  it("支持多问题、逐题多选，并允许只填写自己的看法", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[
          {
            id: "style",
            question: "选择风格",
            options: OPTIONS,
            allowMultiple: true,
          },
          {
            id: "path",
            question: "保存到哪里",
            options: [{ label: "默认目录" }],
            allowMultiple: false,
          },
        ]}
        onSubmit={onSubmit}
      />,
    );

    const submit = screen.getByRole("button", { name: /提交/ });
    await userEvent.click(screen.getByText("选项 A"));
    await userEvent.type(
      screen.getByRole("textbox", { name: /保存到哪里/ }),
      "保存到项目的 reports 目录",
    );
    expect(submit).toBeEnabled();
    await userEvent.click(submit);

    expect(JSON.parse(onSubmit.mock.calls[0][1])).toEqual({
      answers: [
        { question_id: "style", selected: ["选项 A"], free_text: "" },
        {
          question_id: "path",
          selected: [],
          free_text: "保存到项目的 reports 目录",
        },
      ],
    });
  });

  it("单题可以不选选项，仅填写输入框后提交", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="q1"
        question="你有什么建议？"
        options={OPTIONS}
        onSubmit={onSubmit}
      />,
    );

    const submit = screen.getByRole("button", { name: /提交/ });
    await userEvent.type(screen.getByRole("textbox"), "我希望界面更简洁");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);

    expect(JSON.parse(onSubmit.mock.calls[0][1]).answers[0]).toEqual({
      question_id: "q1",
      selected: [],
      free_text: "我希望界面更简洁",
    });
  });

  // 提问失效后再点提交只会静默失败（sidecar 的 pending 表已经没有这个 id），
  // 所以按钮必须消失并给出原因，而不是留着让用户反复点。
  it("失效后撤掉提交按钮并说明原因", () => {
    render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        answerExpired
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText("提问已失效")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /提交/ })).not.toBeInTheDocument();
    expect(screen.getByText(/重新发送消息即可继续/)).toBeInTheDocument();
  });

  it("失效后选项不再可点", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="q1"
        question="要哪种风格？"
        options={OPTIONS}
        allowMultiple
        answerExpired
        onSubmit={onSubmit}
      />,
    );

    await userEvent.click(screen.getByText("选项 A"));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
