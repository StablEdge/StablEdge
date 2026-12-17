import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { AskQuestionCard } from "./AskQuestionCard";

const copyTextMock = vi.hoisted(() => vi.fn());

vi.mock("../messageText", () => ({ copyText: copyTextMock }));

beforeAll(async () => {
  await initI18n("zh-CN");
});

const OPTIONS = [{ label: "选项 A" }, { label: "选项 B", description: "第二个" }];

describe("AskQuestionCard option copy", () => {
  beforeEach(() => {
    copyTextMock.mockReset().mockResolvedValue(true);
  });

  it("copies title:body without selecting the option, even after answering", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const { rerender } = render(
      <AskQuestionCard questionId="q1" question="选哪个？" options={OPTIONS} onSubmit={onSubmit} />,
    );

    const [copyA, copyB] = screen.getAllByTestId("question-option-copy");
    await user.click(copyB);
    expect(copyTextMock).toHaveBeenLastCalledWith("选项 B:第二个");
    expect(screen.getByRole("button", { name: /选项 B/ })).toHaveAttribute("aria-pressed", "false");
    expect(copyB).toHaveAccessibleName("已复制");

    await user.click(copyA);
    expect(copyTextMock).toHaveBeenLastCalledWith("选项 A");

    rerender(
      <AskQuestionCard
        questionId="q1"
        question="选哪个？"
        options={OPTIONS}
        answer="选项 A"
        onSubmit={onSubmit}
      />,
    );
    const answeredCopy = screen.getAllByTestId("question-option-copy")[1];
    expect(answeredCopy).toBeEnabled();
    await user.click(answeredCopy);
    expect(copyTextMock).toHaveBeenLastCalledWith("选项 B:第二个");
  });
});
