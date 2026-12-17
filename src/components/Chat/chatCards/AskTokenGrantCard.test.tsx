import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { AskQuestionCard } from "./AskQuestionCard";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));
// 宿主锁另有单测（secretCardLock.test.tsx）：这里直通，只测卡片本身。
vi.mock("../../../features/mobile-companion/secretCardLock", () => ({
  useSecretCardLock: () => ({
    phoneBusy: false,
    run: async (action: () => Promise<boolean>) => void (await action()),
    answer: async (reply: () => void) => reply(),
  }),
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  invokeCmdMock.mockResolvedValue(null);
});

const GRANT = {
  id: "secret_env_token_grant",
  question: "允许本对话的命令使用代码托管令牌 GH_TOKEN？",
  options: [],
  allowMultiple: false,
  inputKind: "secret_env_token_grant" as const,
  names: ["GH_TOKEN"],
  threadId: "thread-1",
};

function marker(onSubmit: ReturnType<typeof vi.fn>): string {
  const answer = JSON.parse(onSubmit.mock.calls[0][1] as string) as {
    answers: Array<{ selected: string[] }>;
  };
  return answer.answers[0].selected[0];
}

describe("AskTokenGrantCard（经 AskQuestionCard 分发）", () => {
  it("允许后记录本对话授权，只回传确认标记", async () => {
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-1" questions={[GRANT]} onSubmit={onSubmit} />);

    expect(screen.getByTestId("ask-token-grant-card")).toBeInTheDocument();
    expect(screen.getByText("GH_TOKEN")).toBeInTheDocument();
    expect(screen.getByText(/可能把令牌写进文件或发到网络/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /允许本对话使用/ }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_TOKEN_GRANT,
      expect.objectContaining({ threadId: "thread-1" }),
    );
    expect(marker(onSubmit)).toBe("secret_env_granted");
  });

  it("拒绝不调用宿主", async () => {
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-2" questions={[GRANT]} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(marker(onSubmit)).toBe("secret_env_declined");
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("没有对话 id 时不能允许", () => {
    render(
      <AskQuestionCard
        questionId="batch-3"
        questions={[{ ...GRANT, threadId: undefined }]}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /允许本对话使用/ })).toBeDisabled();
  });

  it("已作答显示已允许", () => {
    const answer = JSON.stringify({
      answers: [{ question_id: GRANT.id, selected: ["secret_env_granted"], free_text: "" }],
    });
    render(
      <AskQuestionCard
        questionId="batch-4"
        questions={[GRANT]}
        answer={answer}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已允许本对话使用")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /允许本对话使用/ })).not.toBeInTheDocument();
  });
});
