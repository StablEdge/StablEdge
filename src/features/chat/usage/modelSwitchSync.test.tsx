// @vitest-environment jsdom
/**
 * 0052 / 0091 回归：换模型后，输入框底栏的模型选择器与上下文用量面板（模型行、窗口）
 * 立即显示对话当前选择的模型。覆盖手动切换、采纳兜底模型、切换对话、新建对话。
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(), getAgent: vi.fn() },
}));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(async () => undefined),
}));
// 只需要 chat store 的用量切片：用同形状的真 zustand store 代替，免去持久化与流恢复的依赖。
vi.mock("../../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return { useChatStore: create(() => ({ contextUsageByThread: {} })) };
});

import { formatNumber, getLocale, initI18n } from "../../../i18n";
import { ModelSelector } from "../../../components/Chat/ModelSelector";
import { useChatStore } from "../../../stores/chatStore";
import { useModelStore, type ChatModel } from "../../../stores/modelStore";
import { adoptFailoverModel } from "../model-failover/adoptFailoverModel";
import { ContextUsagePanel } from "./ContextUsagePanel";
import { useContextUsage } from "./useContextUsage";

const THREAD = "t-switch";
const OTHER = "t-other";

/** X：切换前的模型（上一次 usage 来自它）；Y、Z：切换后的模型。 */
const X: ChatModel = {
  key: "gpt-sol",
  label: "GPT-6.1 Sol",
  displayName: "GPT-6.1 Sol",
  contextWindowTokens: 400_000,
};
const Y: ChatModel = {
  key: "claude-sonnet",
  label: "Claude Sonnet",
  displayName: "Claude Sonnet",
  contextWindowTokens: 1_000_000,
};
const Z: ChatModel = {
  key: "kimi-k3",
  label: "Kimi K3",
  displayName: "Kimi K3",
  contextWindowTokens: 256_000,
};

const xScope = {
  contextTokens: 40_000,
  contextWindow: 400_000,
  modelKey: X.key,
  cumulativeTokens: 40_000,
};

function Harness({ threadId }: { threadId: string | null }) {
  const view = useContextUsage(threadId);
  return (
    <>
      <ModelSelector threadId={threadId} />
      <span data-testid="probe-model">{view.modelKey}</span>
      <span data-testid="probe-window">{view.contextWindow}</span>
      <ContextUsagePanel view={view} compact="nothing" onCompact={() => undefined} />
    </>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function render(threadId: string | null) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root?.render(<Harness threadId={threadId} />));
}

function rerender(threadId: string | null) {
  act(() => root?.render(<Harness threadId={threadId} />));
}

const text = (testId: string) =>
  host?.querySelector(`[data-testid='${testId}']`)?.textContent ?? "";

/** 底栏选择器、面板模型行与分母都显示 `model`，且不再出现 `stale`。 */
function expectShows(model: ChatModel, stale: ChatModel) {
  expect(text("model-cascader-trigger")).toContain(model.displayName);
  expect(text("model-cascader-trigger")).not.toContain(stale.displayName);
  const panel = text("context-usage-panel");
  expect(panel).toContain(model.displayName);
  expect(panel).not.toContain(stale.displayName);
  expect(panel).toContain(formatNumber(model.contextWindowTokens ?? 0, getLocale()));
  expect(text("probe-model")).toBe(model.key);
  expect(text("probe-window")).toBe(String(model.contextWindowTokens));
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useModelStore.setState({
    models: [X, Y, Z],
    selectedModelKey: X.key,
    enableThinking: true,
    modelByThread: { [THREAD]: X.key, [OTHER]: X.key },
    thinkingByThread: {},
    effortByModel: {},
    effortByThread: {},
    catalogStatus: "ready",
  });
  const usage = (segment: string) => ({
    currentSegmentId: segment,
    modeSignature: "agent:complex",
    currentSegment: { ...xScope },
    lifetime: { ...xScope },
  });
  useChatStore.setState({
    contextUsageByThread: { [THREAD]: usage("segment-a"), [OTHER]: usage("segment-b") },
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("换模型后底栏选择器与上下文面板同步（0052/0091）", () => {
  it("切换前显示上一次用量的模型与实测窗口", () => {
    render(THREAD);
    expectShows(X, Y);
  });

  it("手动切换：选择器与面板立即显示新模型和它的窗口", () => {
    render(THREAD);
    act(() => useModelStore.getState().setThreadModel(THREAD, Y.key));
    expectShows(Y, X);
  });

  it("采纳兜底模型：选择器与面板立即显示兜底模型", () => {
    render(THREAD);
    act(() => {
      expect(adoptFailoverModel(THREAD, Y.key)).toBe(true);
    });
    expectShows(Y, X);
  });

  it("切换对话：各自显示自己选择的模型，切回来仍是新模型", () => {
    render(THREAD);
    act(() => useModelStore.getState().setThreadModel(THREAD, Y.key));
    rerender(OTHER);
    expectShows(X, Y);
    rerender(THREAD);
    expectShows(Y, X);
  });

  it("新建对话：跟随最近使用的模型，在新对话里选别的模型立即生效", () => {
    act(() => useModelStore.getState().setThreadModel(THREAD, Y.key));
    render(null);
    expectShows(Y, X);
    act(() => useModelStore.getState().setThreadModel(null, Z.key));
    expectShows(Z, Y);
  });
});
