import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: async () => ({ version: "9.9.9", build_unix: 0, platform: "windows-x86_64" }),
}));

import { ChatErrorNotice } from "../../components/Chat/ChatErrorNotice";
import { createDabErrorDetail, DAB_ERROR_CODE, decideDabError } from "../../entities/errors";
import { AGENT_SLOTS, useModelStore, type AgentSlot } from "../../stores/modelStore";
import { useModelNameMemoryStore } from "../../stores/modelNameMemoryStore";
import { MODEL_FALLBACK_PICKER_MAX_BUTTONS, ModelFallbackPicker } from "./ModelFallbackPicker";

const THREAD = "thread-pick";
// key 统一用不带供应商前缀的形状，级联选择器里都落在同一组。
const CURRENT = "model-current";
const SUCC = "model-succ";
const SLOT = "model-slot";
const CHAIN_1 = "model-chain-1";
const CHAIN_2 = "model-chain-2";
const model = (key: string, displayName: string) => ({ key, label: displayName, displayName });
const assignmentsOf = (agent: string) =>
  ({
    ...Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])),
    agent,
  }) as Record<AgentSlot, string>;
const candidateLabels = () =>
  screen.queryAllByTestId("model-fallback-candidate").map((button) => button.textContent);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useModelNameMemoryStore.setState({ names: {} });
  useModelStore.setState({
    models: [
      model(CURRENT, "Current"),
      model(SUCC, "Successor"),
      model(SLOT, "Slot"),
      model(CHAIN_1, "Chain 1"),
      model(CHAIN_2, "Chain 2"),
    ],
    modelSuccessors: { [CURRENT]: SUCC },
    assignments: assignmentsOf(SLOT),
    fallbackModels: [CHAIN_1, CHAIN_2],
    catalogStatus: "ready",
    selectedModelKey: CURRENT,
    modelByThread: { [THREAD]: CURRENT },
  });
});

describe("ModelFallbackPicker", () => {
  it("lists candidates in fallback order, capped, without the current model", () => {
    render(<ModelFallbackPicker threadId={THREAD} onPicked={() => undefined} />);

    expect(candidateLabels()).toEqual(["改用 Successor", "改用 Slot", "改用 Chain 1"]);
    expect(candidateLabels()).toHaveLength(MODEL_FALLBACK_PICKER_MAX_BUTTONS);
  });

  it("skips models this turn already tried", () => {
    render(
      <ModelFallbackPicker
        threadId={THREAD}
        excludeKeys={[CURRENT, SUCC]}
        onPicked={() => undefined}
      />,
    );

    expect(candidateLabels()).toEqual(["改用 Slot", "改用 Chain 1", "改用 Chain 2"]);
  });

  it("switches this thread's model and reports the pick", () => {
    const onPicked = vi.fn();
    render(<ModelFallbackPicker threadId={THREAD} onPicked={onPicked} />);

    fireEvent.click(screen.getByText("改用 Slot"));

    expect(useModelStore.getState().modelByThread[THREAD]).toBe(SLOT);
    expect(onPicked).toHaveBeenCalledOnce();
  });

  it("also offers the full model picker", () => {
    const onPicked = vi.fn();
    render(<ModelFallbackPicker threadId={THREAD} onPicked={onPicked} />);

    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    fireEvent.click(screen.getByText("Chain 2"));

    expect(useModelStore.getState().modelByThread[THREAD]).toBe(CHAIN_2);
    expect(onPicked).toHaveBeenCalledOnce();
  });

  it("renders nothing without a catalog", () => {
    useModelStore.setState({ models: [] });
    render(<ModelFallbackPicker threadId={THREAD} onPicked={() => undefined} />);

    expect(screen.queryByTestId("model-fallback-picker")).toBeNull();
  });
});

describe("ChatErrorNotice pick_model", () => {
  const noticeOf = (code: string) => {
    const detail = createDabErrorDetail(code, "raw", { retryable: false });
    return { detail, decision: decideDabError(detail), streamId: "s1", createdAt: 1 };
  };

  it("shows the picker for MODEL_UNAVAILABLE_NO_FALLBACK and dismisses after a pick", () => {
    const dismiss = vi.fn();
    render(
      <ChatErrorNotice
        notice={noticeOf(DAB_ERROR_CODE.MODEL_UNAVAILABLE_NO_FALLBACK)}
        threadId={THREAD}
        onDismiss={dismiss}
        onRefreshModels={() => undefined}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "所选模型已下架或不可用，也没有找到可以接替的模型，请换一个模型。",
    );
    fireEvent.click(screen.getByText("改用 Successor"));
    expect(useModelStore.getState().modelByThread[THREAD]).toBe(SUCC);
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it("shows the picker for PROVIDER_QUOTA_EXHAUSTED, excluding models from the report", () => {
    render(
      <ChatErrorNotice
        notice={{
          ...noticeOf(DAB_ERROR_CODE.PROVIDER_QUOTA_EXHAUSTED),
          report: { fallback_models: `${CURRENT} -> ${SUCC}` },
        }}
        threadId={THREAD}
        onDismiss={() => undefined}
        onRefreshModels={() => undefined}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("该模型服务额度已用尽");
    expect(candidateLabels()[0]).toBe("改用 Slot");
  });

  it("has no picker for other codes or without a thread", () => {
    const { rerender } = render(
      <ChatErrorNotice
        notice={noticeOf(DAB_ERROR_CODE.MODEL_NOT_FOUND)}
        threadId={THREAD}
        onDismiss={() => undefined}
        onRefreshModels={() => undefined}
      />,
    );
    expect(screen.queryByTestId("model-fallback-picker")).toBeNull();
    rerender(
      <ChatErrorNotice
        notice={noticeOf(DAB_ERROR_CODE.MODEL_UNAVAILABLE_NO_FALLBACK)}
        onDismiss={() => undefined}
        onRefreshModels={() => undefined}
      />,
    );
    expect(screen.queryByTestId("model-fallback-picker")).toBeNull();
  });
});
