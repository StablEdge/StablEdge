import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  apiClient: { getAgent: vi.fn() },
}));
vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(),
}));

import { apiClient } from "../api/client";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
  type ChatModel,
} from "./modelStore";

const m = (key: string): ChatModel => ({ key, label: key, displayName: key });

describe("model store per-thread isolation", () => {
  beforeEach(() => {
    useModelStore.setState({
      models: [m("claude"), m("qwen"), m("deepseek")],
      selectedModelKey: "claude",
      enableThinking: true,
      modelByThread: {},
      thinkingByThread: {},
      effortByModel: {},
      catalogStatus: "ready",
    });
  });

  it("switching the model in one tab does not change another pinned tab", () => {
    const store = useModelStore.getState();
    store.ensureThreadPinned("thread-a");
    store.ensureThreadPinned("thread-b");

    store.setThreadModel("thread-a", "qwen");

    const state = useModelStore.getState();
    expect(resolveThreadModelKey(state, "thread-a")).toBe("qwen");
    expect(resolveThreadModelKey(state, "thread-b")).toBe("claude");
    // 最近使用刷新为 qwen：新标签 / 草稿默认跟随。
    expect(state.selectedModelKey).toBe("qwen");
    expect(resolveThreadModelKey(state, null)).toBe("qwen");
    expect(resolveThreadModelKey(state, "thread-new")).toBe("qwen");
  });

  it("ensureThreadPinned never overrides an existing record", () => {
    const store = useModelStore.getState();
    store.setThreadModel("thread-a", "deepseek");
    store.setThreadThinking("thread-a", false);

    useModelStore
      .getState()
      .ensureThreadPinned("thread-a", { modelKey: "qwen", enableThinking: true });

    const state = useModelStore.getState();
    expect(state.modelByThread["thread-a"]).toBe("deepseek");
    expect(state.thinkingByThread["thread-a"]).toBe(false);
  });

  it("ensureThreadPinned with a send snapshot pins the model actually used", () => {
    useModelStore
      .getState()
      .ensureThreadPinned("thread-x", { modelKey: "qwen", enableThinking: false });
    const state = useModelStore.getState();
    expect(resolveThreadModelKey(state, "thread-x")).toBe("qwen");
    expect(resolveThreadThinking(state, "thread-x")).toBe(false);
    // 快照不改默认值。
    expect(state.selectedModelKey).toBe("claude");
    expect(state.enableThinking).toBe(true);
  });

  it("thinking toggle is isolated per thread", () => {
    const store = useModelStore.getState();
    store.ensureThreadPinned("thread-a");
    store.ensureThreadPinned("thread-b");

    store.setThreadThinking("thread-a", false);

    const state = useModelStore.getState();
    expect(resolveThreadThinking(state, "thread-a")).toBe(false);
    expect(resolveThreadThinking(state, "thread-b")).toBe(true);
    expect(state.enableThinking).toBe(false);
    expect(resolveThreadThinking(state, null)).toBe(false);
  });

  it("selectThreadModelEffort pins model per thread and shares effort per model", () => {
    const store = useModelStore.getState();
    store.selectThreadModelEffort("thread-a", "qwen", "high");

    const state = useModelStore.getState();
    expect(state.modelByThread["thread-a"]).toBe("qwen");
    expect(state.effortByModel.qwen).toBe("high");
    expect(state.selectedModelKey).toBe("qwen");
  });

  it("draft (null thread) only updates the last-used default", () => {
    useModelStore.getState().setThreadModel(null, "deepseek");
    useModelStore.getState().setThreadThinking(null, false);
    const state = useModelStore.getState();
    expect(state.selectedModelKey).toBe("deepseek");
    expect(state.enableThinking).toBe(false);
    expect(state.modelByThread).toEqual({});
    expect(state.thinkingByThread).toEqual({});
  });

  it("forgetThread drops both records", () => {
    const store = useModelStore.getState();
    store.setThreadModel("thread-a", "qwen");
    store.setThreadThinking("thread-a", false);
    useModelStore.getState().forgetThread("thread-a");
    const state = useModelStore.getState();
    expect(state.modelByThread).toEqual({});
    expect(state.thinkingByThread).toEqual({});
  });

  it("loadModels re-pins threads on retired models by the fallback order", async () => {
    useModelStore.setState({
      assignments: { ...useModelStore.getState().assignments, agent: "claude" },
      fallbackModels: [],
    });
    useModelStore.getState().setThreadModel("thread-a", "qwen");
    useModelStore.getState().setThreadModel("thread-b", "claude");
    vi.mocked(apiClient.getAgent).mockResolvedValue({
      models: [{ model_key: "claude", display_name: "Claude" }],
    });

    await useModelStore.getState().loadModels();

    const state = useModelStore.getState();
    // 0.4.6-2：已下架的对话按回退顺序（这里是对话兜底模型）改钉，不再回退「最近使用」。
    expect(state.modelByThread).toEqual({ "thread-a": "claude", "thread-b": "claude" });
    expect(resolveThreadModelKey(state, "thread-a")).toBe("claude");
  });

  it("loadModels keeps a retired pin when nothing can take over (the user picks)", async () => {
    useModelStore.setState({
      assignments: { ...useModelStore.getState().assignments, agent: "" },
      fallbackModels: [],
    });
    useModelStore.getState().setThreadModel("thread-a", "qwen");
    useModelStore.getState().setThreadModel("thread-b", "claude");
    vi.mocked(apiClient.getAgent).mockResolvedValue({
      models: [{ model_key: "claude", display_name: "Claude" }],
    });

    await useModelStore.getState().loadModels();

    const state = useModelStore.getState();
    expect(state.modelByThread).toEqual({ "thread-a": "qwen", "thread-b": "claude" });
  });
});
