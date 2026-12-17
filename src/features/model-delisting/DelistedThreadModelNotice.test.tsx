import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../quota-extension", () => ({
  BudgetExtensionEntry: () => null,
  QuotaRefreshButton: () => null,
}));

import { ModelSelector } from "../../components/Chat/ModelSelector";
import { useModelStore } from "../../stores/modelStore";
import { NEW_THREAD_DRAFT_KEY } from "../chat/draft/constants";
import { arrangeStrip } from "../chat/colleague-strip/stripTestFixtures";
import { ThreadComposerNotice } from "../chat/ThreadComposerNotice";
import { DelistedThreadModelNotice } from "./DelistedThreadModelNotice";
import { useThreadDelistedNoticeStore } from "./threadDelistedNotice";
import { useModelNameMemoryStore } from "../../stores/modelNameMemoryStore";

const THREAD = "thread-delisted";
const model = (key: string, displayName: string) => ({ key, label: displayName, displayName });
const NOTICE_TEXT =
  "这个对话原来用的模型「model-x」已下架，已自动改用「Model Y」。可以在输入框左下角重新选择。";

const dismissButton = (onClick: () => void) => (
  <button type="button" onClick={onClick}>
    close
  </button>
);

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  arrangeStrip({ segments: [] });
  useModelStore.setState({
    models: [model("model-y", "Model Y"), model("model-w", "Model W")],
    catalogStatus: "ready",
    selectedModelKey: "model-y",
    modelByThread: {},
  });
  useThreadDelistedNoticeStore.setState({
    byThread: {
      [THREAD]: { from: "model-x", to: "model-y" },
      [NEW_THREAD_DRAFT_KEY]: { from: "model-x", to: "model-y" },
    },
  });
});

afterEach(() => {
  useThreadDelistedNoticeStore.setState({ byThread: {} });
  useModelNameMemoryStore.setState({ names: {} });
});

describe("对话模型已下架的提示", () => {
  it("显示原模型和自动改用的模型名，点关闭后消失", () => {
    render(<DelistedThreadModelNotice noticeKey={THREAD} dismissButton={dismissButton} />);

    expect(screen.getByTestId("thread-model-delisted")).toHaveTextContent(NOTICE_TEXT);
    // P-017 B3：淡蓝底、不描边，不再是黄色警告条。
    expect(screen.getByTestId("thread-model-delisted")).toHaveClass(
      "bg-info-soft",
      "border-transparent",
    );
    expect(screen.getByTestId("thread-model-delisted")).not.toHaveClass("bg-warning-soft");
    fireEvent.click(screen.getByText("close"));
    expect(screen.queryByTestId("thread-model-delisted")).toBeNull();
    // 只关这一个对话的提示。
    expect(useThreadDelistedNoticeStore.getState().byThread[NEW_THREAD_DRAFT_KEY]).toBeTruthy();
  });

  it("在输入框里重新选了模型后提示消失", () => {
    render(
      <>
        <DelistedThreadModelNotice noticeKey={THREAD} dismissButton={dismissButton} />
        <ModelSelector threadId={THREAD} />
      </>,
    );
    expect(screen.getByTestId("thread-model-delisted")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    fireEvent.click(screen.getByText("Model W"));

    expect(screen.queryByTestId("thread-model-delisted")).toBeNull();
    expect(useModelStore.getState().modelByThread[THREAD]).toBe("model-w");
  });

  it("没有可接替的模型时请用户选一个，选中后改这条对话的模型并关掉提示", () => {
    useModelNameMemoryStore.setState({ names: { "model-x": "Model X" } });
    useThreadDelistedNoticeStore.setState({ byThread: { [THREAD]: { from: "model-x", to: "" } } });
    render(<DelistedThreadModelNotice noticeKey={THREAD} dismissButton={dismissButton} />);

    expect(screen.getByTestId("thread-model-delisted")).toHaveTextContent(
      "这个对话原来用的模型「Model X」已下架，没有找到可以接替的模型，请选一个模型。",
    );
    expect(screen.getByTestId("thread-model-delisted-picker")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("model-cascader-trigger"));
    fireEvent.click(screen.getByText("Model W"));

    expect(useModelStore.getState().modelByThread[THREAD]).toBe("model-w");
    expect(screen.queryByTestId("thread-model-delisted")).toBeNull();
  });

  it("已自动改用时不给选择器", () => {
    render(<DelistedThreadModelNotice noticeKey={THREAD} dismissButton={dismissButton} />);

    expect(screen.queryByTestId("thread-model-delisted-picker")).toBeNull();
  });

  it("草稿对话（还没有 thread）也在输入框上方提示", () => {
    render(<ThreadComposerNotice threadId={null} blockReason={null} />);

    expect(screen.getByTestId("thread-model-delisted")).toHaveTextContent(NOTICE_TEXT);
  });
});
