import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { usePluginActivationStore } from "../../../features/plugin-workspace/pluginActivationStore";
import { AskQuestionCard } from "./AskQuestionCard";

const grantMock = vi.hoisted(() => vi.fn());
const activateMock = vi.hoisted(() => vi.fn());

vi.mock("../../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/buildFlavor")>();
  return { ...actual, BUILD_CAPS: { ...actual.BUILD_CAPS, PLUGIN_INLINE_GRANT: true } };
});
vi.mock("../../../features/knowledge-plugins/grantLocalAccess", () => ({
  grantLocalAccessForPlugin: grantMock,
}));
vi.mock("../../../platform/pluginWorkers", () => ({
  activatePluginForThread: activateMock,
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  grantMock.mockReset();
  activateMock.mockReset();
  usePluginActivationStore.setState({
    catalog: [],
    modes: {},
    activatedByThread: {},
    surfaceAnchors: {},
  });
});

const THREAD = "thread-inline-grant";
const QUESTION = {
  id: "plugin_activation",
  question: "把插件「电脑控制」接入本对话？",
  options: [],
  allowMultiple: false,
  inputKind: "plugin_activation" as const,
  pluginId: "com.stabledge.pc-control",
  pluginName: "电脑控制",
  grantRequired: true,
  threadId: THREAD,
};

describe("AskPluginActivationCard：PLUGIN_INLINE_GRANT（Me）", () => {
  it("本电脑模式未授予时主按钮是「允许并接入」：先授权再接入，回传 plugin_activated", async () => {
    const order: string[] = [];
    grantMock.mockImplementation(async () => void order.push("grant"));
    activateMock.mockImplementation(async () => void order.push("activate"));
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="b-1" questions={[QUESTION]} onSubmit={onSubmit} />);

    expect(screen.queryByRole("button", { name: "去设置授权" })).not.toBeInTheDocument();
    expect(screen.getByText(/随时可在插件详情里收回/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "允许并接入" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["grant", "activate"]);
    expect(grantMock).toHaveBeenCalledWith("com.stabledge.pc-control");
    expect(activateMock).toHaveBeenCalledWith(THREAD, "com.stabledge.pc-control");
    expect(JSON.parse(onSubmit.mock.calls[0][1]).answers[0].selected).toEqual(["plugin_activated"]);
  });

  it("授权失败时留在卡片里提示，不接入、不回传", async () => {
    grantMock.mockRejectedValueOnce(new Error("PLUGIN_NOT_FOUND: com.stabledge.pc-control"));
    const onSubmit = vi.fn();
    render(<AskQuestionCard questionId="b-2" questions={[QUESTION]} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole("button", { name: "允许并接入" }));

    await waitFor(() => expect(screen.getByText(/PLUGIN_NOT_FOUND/)).toBeInTheDocument());
    expect(activateMock).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("已回答（含代答）或已超时的卡片没有「允许并接入」，也不授权", () => {
    const { unmount } = render(
      <AskQuestionCard
        questionId="b-4"
        questions={[QUESTION]}
        answer={JSON.stringify({
          answers: [{ question_id: "plugin_activation", selected: ["plugin_activated"] }],
        })}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "允许并接入" })).not.toBeInTheDocument();
    unmount();
    render(
      <AskQuestionCard questionId="b-5" questions={[QUESTION]} answerExpired onSubmit={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "允许并接入" })).not.toBeInTheDocument();
    expect(grantMock).not.toHaveBeenCalled();
    expect(activateMock).not.toHaveBeenCalled();
  });

  it("不需要授权时仍是普通「接入」，不调授权", async () => {
    activateMock.mockResolvedValueOnce(undefined);
    const onSubmit = vi.fn();
    render(
      <AskQuestionCard
        questionId="b-3"
        questions={[{ ...QUESTION, grantRequired: false }]}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "接入" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(grantMock).not.toHaveBeenCalled();
  });
});
