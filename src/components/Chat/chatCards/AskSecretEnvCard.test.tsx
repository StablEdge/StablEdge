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
  invokeCmdMock.mockResolvedValue([]);
});

const REQUEST = {
  id: "secret_env",
  question: "请录入 OSS_ID / OSS_SECRET：上传到 OSS",
  options: [],
  allowMultiple: false,
  inputKind: "secret_env" as const,
  names: ["OSS_ID", "OSS_SECRET"],
  existing: ["OSS_SECRET"],
  description: "上传到 OSS",
};

const DELETE = {
  id: "secret_env_delete",
  question: "删除密钥变量 API_KEY？",
  options: [],
  allowMultiple: false,
  inputKind: "secret_env_delete" as const,
  names: ["API_KEY"],
};

function submitted(onSubmit: ReturnType<typeof vi.fn>) {
  const [questionId, answer] = onSubmit.mock.calls[0];
  return { questionId, answer: answer as string, parsed: JSON.parse(answer as string) };
}

describe("AskSecretEnvCard（经 AskQuestionCard 分发）", () => {
  it("成对录入直写钥匙串，回传 sidecar 的只有确认标记", async () => {
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="batch-1" questions={[REQUEST]} onSubmit={onSubmit} />);

    expect(screen.getByTestId("ask-secret-env-card")).toBeInTheDocument();
    expect(screen.getAllByText("将覆盖")).toHaveLength(1);
    const save = screen.getByRole("button", { name: /保存/ });
    await userEvent.type(screen.getByLabelText("OSS_ID"), "id-value");
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText("OSS_SECRET"), "secret-value");
    await userEvent.click(save);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({
        items: [
          { name: "OSS_ID", value: "id-value" },
          { name: "OSS_SECRET", value: "secret-value" },
        ],
        description: "上传到 OSS",
        group: "OSS_ID + OSS_SECRET",
        scopeToken: expect.objectContaining({ principalKey: "test" }),
      }),
    );
    const { questionId, answer, parsed } = submitted(onSubmit);
    expect(questionId).toBe("batch-1");
    expect(parsed.answers[0]).toEqual({
      question_id: "secret_env",
      selected: ["secret_env_saved"],
      free_text: "",
    });
    expect(answer).not.toContain("secret-value");
  });

  it("一次 4 个变量：4 个输入框都渲染、在可滚动列表里，填满才可保存并记为一次录入", async () => {
    const names = ["SERVER_HOST", "SERVER_USER", "SERVER_PASSWORD", "SERVER_PORT"];
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-6"
        questions={[{ ...REQUEST, names, existing: [] }]}
        onSubmit={onSubmit}
      />,
    );

    const fields = screen.getByTestId("secret-env-fields");
    expect(fields.className).toContain("overflow-y-auto");
    expect(fields.querySelectorAll("input[type='password']")).toHaveLength(names.length);
    const save = screen.getByRole("button", { name: /保存/ });
    for (const name of names) {
      expect(save).toBeDisabled();
      await userEvent.type(screen.getByLabelText(name), `${name}-value`);
    }
    await userEvent.click(save);

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    // 挂载时另有一次 SECRET_ENV_LIST 做组容量预检（Q-84）；写入只有一次。
    const sets = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.SECRET_ENV_SET);
    expect(sets).toHaveLength(1);
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({
        items: names.map((name) => ({ name, value: `${name}-value` })),
      }),
    );
  });

  it("保存失败时不回答，留在卡片上显示错误", async () => {
    invokeCmdMock.mockRejectedValueOnce(new Error("keyring locked"));
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-2"
        questions={[{ ...REQUEST, names: ["API_KEY"], existing: [] }]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.type(screen.getByLabelText("API_KEY"), "value");
    await userEvent.click(screen.getByRole("button", { name: /保存/ }));
    expect(await screen.findByText(/keyring locked/)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("删除须确认；拒绝只回确认标记且不调用删除", async () => {
    const onSubmit = vi.fn();
    const { unmount } = render(
      <AskQuestionCard questionId="batch-3" questions={[DELETE]} onSubmit={onSubmit} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "保留" }));
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(submitted(onSubmit).parsed.answers[0].selected).toEqual(["secret_env_declined"]);
    unmount();

    const onConfirm = vi.fn();
    render(<AskQuestionCard questionId="batch-4" questions={[DELETE]} onSubmit={onConfirm} />);
    await userEvent.click(screen.getByRole("button", { name: /确认删除/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_DELETE,
      expect.objectContaining({ names: ["API_KEY"] }),
    );
    expect(submitted(onConfirm).parsed.answers[0].selected).toEqual(["secret_env_deleted"]);
  });

  it("Q-84：卡片用 agent 建议的组名，用户改过后以用户的为准写入", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-7"
        questions={[{ ...REQUEST, existing: [], group: "对象存储" }]}
        onSubmit={onSubmit}
      />,
    );
    const groupInput = screen.getByLabelText("组名");
    expect(groupInput).toHaveValue("对象存储");
    await userEvent.clear(groupInput);
    await userEvent.type(groupInput, "OSS 生产");
    await userEvent.type(screen.getByLabelText("OSS_ID"), "id");
    await userEvent.type(screen.getByLabelText("OSS_SECRET"), "secret");
    await userEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({ group: "OSS 生产" }),
    );
  });

  it("Q-84：目标组放不下时提示已满并禁用保存，清空组名即可保存", async () => {
    const members = ["A", "B", "C", "D", "E", "F"].map((name) => ({
      name: `SRV_${name}`,
      description: "",
      group: "Server",
      groupId: "g-1",
      createdAtMs: 1,
      updatedAtMs: 1,
      available: true,
    }));
    invokeCmdMock.mockImplementation(async (cmd: string) =>
      cmd === CMD.SECRET_ENV_LIST ? members : [],
    );
    render(
      <AskQuestionCard
        questionId="batch-8"
        questions={[{ ...REQUEST, names: ["SRV_NEW"], existing: [], group: "server" }]}
        onSubmit={vi.fn()}
      />,
    );
    expect(await screen.findByTestId("secret-env-group-full")).toHaveTextContent("6");
    await userEvent.type(screen.getByLabelText("SRV_NEW"), "value");
    const save = screen.getByRole("button", { name: /保存/ });
    expect(save).toBeDisabled();
    await userEvent.clear(screen.getByLabelText("组名"));
    expect(screen.queryByTestId("secret-env-group-full")).not.toBeInTheDocument();
    expect(save).toBeEnabled();
  });

  it("单个变量且没有建议组名时不取列表、不入组", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-9"
        questions={[{ ...REQUEST, names: ["API_KEY"], existing: [] }]}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByLabelText("组名")).toHaveValue("");
    await userEvent.type(screen.getByLabelText("API_KEY"), "value");
    await userEvent.click(screen.getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.SECRET_ENV_LIST, expect.anything());
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.SECRET_ENV_SET,
      expect.objectContaining({ group: null }),
    );
  });

  it("已回答的卡片只显示结果", () => {
    render(
      <AskQuestionCard
        questionId="batch-5"
        questions={[REQUEST]}
        answer={JSON.stringify({
          answers: [{ question_id: "secret_env", selected: ["secret_env_saved"] }],
        })}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("已保存到本机钥匙串")).toBeInTheDocument();
    expect(screen.queryByLabelText("OSS_ID")).not.toBeInTheDocument();
  });
});
