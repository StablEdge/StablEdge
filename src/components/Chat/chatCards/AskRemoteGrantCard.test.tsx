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
  id: "secret_env_remote_grant",
  question: "允许把密钥 API_KEY 送到 SSH 主机 deploy@10.0.0.5:22 执行命令？",
  options: [],
  allowMultiple: false,
  inputKind: "secret_env_remote_grant" as const,
  names: ["API_KEY"],
  profileId: "p-1",
  host: "deploy@10.0.0.5:22",
};

function marker(onSubmit: ReturnType<typeof vi.fn>): string {
  const answer = JSON.parse(onSubmit.mock.calls[0][1] as string) as {
    answers: Array<{ selected: string[]; free_text: string }>;
  };
  expect(answer.answers[0].free_text).toBe("");
  return answer.answers[0].selected[0];
}

describe("AskRemoteGrantCard（经 AskQuestionCard 分发）", () => {
  it("显示主机、变量与远端风险，允许后按 profile 记录授权并只回确认标记", async () => {
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-1" questions={[GRANT]} onSubmit={onSubmit} />);

    expect(screen.getByTestId("ask-remote-grant-card")).toBeInTheDocument();
    expect(screen.getByTestId("remote-grant-host")).toHaveTextContent("deploy@10.0.0.5:22");
    expect(screen.getByText("API_KEY")).toBeInTheDocument();
    expect(screen.getByText(/远端的 root 和以同一账号运行的其他进程/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /允许送到这台主机/ }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_REMOTE_GRANT,
      expect.objectContaining({ profileId: "p-1", names: ["API_KEY"] }),
    );
    expect(marker(onSubmit)).toBe("secret_env_granted");
  });

  it("宿主授权失败时不回传确认标记", async () => {
    invokeCmdMock.mockRejectedValue(new Error("SECRET_ENV_RESERVED_NAME"));
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-2" questions={[GRANT]} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("button", { name: /允许送到这台主机/ }));
    expect(await screen.findByText(/SECRET_ENV_RESERVED_NAME/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("拒绝不调用宿主", async () => {
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-3" questions={[GRANT]} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(marker(onSubmit)).toBe("secret_env_declined");
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("没有 profile id 时不能允许", () => {
    render(
      <AskQuestionCard
        questionId="batch-4"
        questions={[{ ...GRANT, profileId: undefined }]}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /允许送到这台主机/ })).toBeDisabled();
  });

  it("已作答显示已允许", () => {
    const answer = JSON.stringify({
      answers: [{ question_id: GRANT.id, selected: ["secret_env_granted"], free_text: "" }],
    });
    render(
      <AskQuestionCard
        questionId="batch-5"
        questions={[GRANT]}
        answer={answer}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已允许送到这台主机")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /允许送到这台主机/ })).not.toBeInTheDocument();
  });
});
