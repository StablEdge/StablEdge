import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { usePluginActivationStore } from "../../../features/plugin-workspace/pluginActivationStore";
import { AskQuestionCard } from "./AskQuestionCard";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const abilityFocusMock = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));
vi.mock("../../../stores/abilityFocusRequestStore", () => ({
  requestAbilityFocus: abilityFocusMock,
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset();
  abilityFocusMock.mockReset();
  usePluginActivationStore.setState({
    catalog: [],
    modes: {},
    activatedByThread: {},
    surfaceAnchors: {},
  });
});

const THREAD = "thread-q314";
const ACTIVATION_QUESTION = {
  id: "plugin_activation",
  question: "把插件「PC 控制」接入本对话？",
  options: [],
  allowMultiple: false,
  inputKind: "plugin_activation" as const,
  pluginId: "com.example.pc",
  pluginName: "PC 控制",
  grantRequired: false,
  threadId: THREAD,
};

function lastAnswer(onSubmit: ReturnType<typeof vi.fn>) {
  return JSON.parse(onSubmit.mock.calls[0][1]);
}

describe("AskPluginActivationCard（经 AskQuestionCard 分发）", () => {
  it("点「接入」先经宿主命令校验，再写接入表，回传 plugin_activated 并写明下一条消息生效", async () => {
    invokeCmdMock.mockResolvedValueOnce({
      plugin_id: "com.example.pc",
      name: "PC Control",
      display_name: "PC 控制",
    });
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[ACTIVATION_QUESTION]}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId("ask-plugin-activation-card")).toBeInTheDocument();
    expect(screen.getByText(/接入后从下一条消息开始生效/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "接入" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.PLUGIN_THREAD_ACTIVATE,
      expect.objectContaining({
        threadId: THREAD,
        pluginId: "com.example.pc",
        scopeToken: expect.objectContaining({ principalKey: "test" }),
      }),
    );
    expect(usePluginActivationStore.getState().activatedByThread[THREAD]).toEqual([
      "com.example.pc",
    ]);
    expect(lastAnswer(onSubmit)).toEqual({
      answers: [
        { question_id: "plugin_activation", selected: ["plugin_activated"], free_text: "" },
      ],
    });
  });

  it("宿主拒绝时留在卡片内提示，不写接入表、不回传答案", async () => {
    invokeCmdMock.mockRejectedValueOnce(new Error("PLUGIN_ACTIVATION_MOBILE_RELAXED"));
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[ACTIVATION_QUESTION]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "接入" }));

    await waitFor(() =>
      expect(screen.getByText(/PLUGIN_ACTIVATION_MOBILE_RELAXED/)).toBeInTheDocument(),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(usePluginActivationStore.getState().activatedByThread[THREAD]).toBeUndefined();
  });

  it("本电脑模式未授予：主按钮是「去设置授权」，只回 plugin_grant_opened，不调接入命令", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[{ ...ACTIVATION_QUESTION, grantRequired: true }]}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.queryByRole("button", { name: "接入" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "去设置授权" }));

    expect(abilityFocusMock).toHaveBeenCalledWith("plugin", "com.example.pc");
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(lastAnswer(onSubmit)).toEqual({
      answers: [
        { question_id: "plugin_activation", selected: ["plugin_grant_opened"], free_text: "" },
      ],
    });
    expect(usePluginActivationStore.getState().activatedByThread[THREAD]).toBeUndefined();
  });

  it("「暂不接入」回传 plugin_declined，不调接入命令", async () => {
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="batch-1"
        questions={[ACTIVATION_QUESTION]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "暂不接入" }));
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(lastAnswer(onSubmit)).toEqual({
      answers: [{ question_id: "plugin_activation", selected: ["plugin_declined"], free_text: "" }],
    });
  });

  it("已接入的卡片显示下一条消息生效，且没有「接入」「暂不接入」按钮", () => {
    render(
      <AskQuestionCard
        questionId="batch-2"
        questions={[ACTIVATION_QUESTION]}
        answer={JSON.stringify({
          answers: [{ question_id: "plugin_activation", selected: ["plugin_activated"] }],
        })}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText(/已接入「PC 控制」，从下一条消息开始生效/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "接入" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "暂不接入" })).not.toBeInTheDocument();
  });
});
