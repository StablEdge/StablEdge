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
});

const CREDENTIAL_QUESTION = {
  id: "credential",
  question: "请提供 example.com 的账号密码",
  options: [],
  allowMultiple: false,
  inputKind: "credential" as const,
  domain: "example.com",
};

describe("AskCredentialCard（经 AskQuestionCard 分发）", () => {
  it("密码直写保管箱（owner=agent），回传 sidecar 的只有确认标记与用户名", async () => {
    invokeCmdMock.mockResolvedValueOnce({
      id: "c1",
      domain: "example.com",
      username: "alice",
      owner: "agent",
      verified: true,
      updatedAt: 1,
    });
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[CREDENTIAL_QUESTION]}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId("ask-credential-card")).toBeInTheDocument();
    expect(screen.getByText("example.com")).toBeInTheDocument();
    // 凭据卡不渲染普通提问的自由文本框。
    expect(screen.queryByRole("textbox", { name: /你的看法/ })).not.toBeInTheDocument();

    const save = screen.getByRole("button", { name: /保存到保管箱/ });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText("用户名 / 邮箱"), "alice");
    await userEvent.type(screen.getByLabelText("密码"), "hunter2");
    expect(save).toBeEnabled();
    await userEvent.click(save);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.BROWSER_CREDENTIAL_UPSERT,
      expect.objectContaining({
        id: null,
        domain: "example.com",
        username: "alice",
        password: "hunter2",
        owner: "agent",
        scopeToken: expect.objectContaining({ principalKey: "test" }),
      }),
    );
    const [questionId, answer] = onSubmit.mock.calls[0];
    expect(questionId).toBe("batch-1");
    expect(JSON.parse(answer)).toEqual({
      answers: [{ question_id: "credential", selected: ["credential_saved"], free_text: "alice" }],
    });
    expect(answer).not.toContain("hunter2");
  });

  it("保存失败时留在卡片内提示，不回传答案", async () => {
    invokeCmdMock.mockRejectedValueOnce(new Error("keyring unavailable"));
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[CREDENTIAL_QUESTION]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.type(screen.getByLabelText("用户名 / 邮箱"), "alice");
    await userEvent.type(screen.getByLabelText("密码"), "pw");
    await userEvent.click(screen.getByRole("button", { name: /保存到保管箱/ }));

    await waitFor(() => expect(screen.getByText(/keyring unavailable/)).toBeInTheDocument());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("「暂不提供」回传 credential_declined，不触碰保管箱", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[CREDENTIAL_QUESTION]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "暂不提供" }));
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(JSON.parse(onSubmit.mock.calls[0][1])).toEqual({
      answers: [{ question_id: "credential", selected: ["credential_declined"], free_text: "" }],
    });
  });

  it("已回答态展示已保存的用户名，且不再有输入框", () => {
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[CREDENTIAL_QUESTION]}
        answer={JSON.stringify({
          answers: [
            { question_id: "credential", selected: ["credential_saved"], free_text: "alice" },
          ],
        })}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已保存")).toBeInTheDocument();
    expect(screen.getByText(/已保存账号 alice/)).toBeInTheDocument();
    expect(screen.queryByLabelText("密码")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /保存到保管箱/ })).not.toBeInTheDocument();
  });
});
