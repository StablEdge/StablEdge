import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n, tChat } from "../../../i18n";
import { QUESTION_SOURCE_KIND } from "../../../entities/chat/questionSource";
import { AskQuestionCard } from "./AskQuestionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const OPTIONS = [{ label: "用已登录的浏览器" }];

describe("AskQuestionCard 来源标注", () => {
  it("子代理发来的提问卡标明来自哪个子代理", () => {
    render(
      <AskQuestionCard
        questionId="q-sub"
        question="用哪个登录态？"
        options={OPTIONS}
        source={{ workerId: "call-1", name: "researcher", kind: QUESTION_SOURCE_KIND.SUBAGENT }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("question-source")).toHaveTextContent("来自子代理 researcher");
    expect(screen.getByText("用哪个登录态？")).toBeInTheDocument();
  });

  it("Team 成员发来的卡片标明成员名", () => {
    render(
      <AskQuestionCard
        questionId="q-member"
        questions={[
          {
            id: "secret",
            question: "录入 GITHUB_TOKEN",
            options: [],
            allowMultiple: false,
            inputKind: "secret_env",
            names: ["GITHUB_TOKEN"],
          },
        ]}
        source={{ workerId: "team-1", name: "开发小王", kind: QUESTION_SOURCE_KIND.TEAM_MEMBER }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("question-source")).toHaveTextContent("来自成员 开发小王");
  });

  it("没有名称时退回 worker id", () => {
    render(
      <AskQuestionCard
        questionId="q-anon"
        question="继续吗？"
        options={OPTIONS}
        source={{ workerId: "call-9", name: "", kind: QUESTION_SOURCE_KIND.SUBAGENT }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("question-source")).toHaveTextContent("来自子代理 call-9");
  });

  it("父对话自己的提问卡不显示来源", () => {
    render(
      <AskQuestionCard
        questionId="q-main"
        question="继续吗？"
        options={OPTIONS}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("question-source")).not.toBeInTheDocument();
  });

  it("en-US 文案", async () => {
    await initI18n("en-US");
    const { unmount } = render(
      <AskQuestionCard
        questionId="q-en"
        question="Which login?"
        options={OPTIONS}
        source={{ workerId: "call-1", name: "researcher", kind: QUESTION_SOURCE_KIND.SUBAGENT }}
        onSubmit={vi.fn()}
      />,
    );
    const expected = tChat("question.source.subagent", { name: "researcher" });
    expect(expected).toMatch(/researcher/);
    expect(expected).not.toMatch(/[\u3400-\u9fff]/);
    expect(screen.getByTestId("question-source")).toHaveTextContent(expected);
    unmount();
    await initI18n("zh-CN");
  });
});
