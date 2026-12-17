import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAgent } = vi.hoisted(() => ({ getAgent: vi.fn() }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent },
}));
vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(),
}));

import { AGENT_SLOTS, resolveThreadModelKey, useModelStore, type AgentSlot } from "./modelStore";
import type { ChatModel } from "./modelCatalog";
import { useModelNameMemoryStore } from "./modelNameMemoryStore";
import { useThreadDelistedNoticeStore } from "../features/model-delisting/threadDelistedNotice";
import { NEW_THREAD_DRAFT_KEY } from "../features/chat/draft/constants";

type WireModel = { model_key: string; display_name: string };
type Successor = { from_model_key: string; to_model_key: string };

const wire = (key: string, name: string = key): WireModel => ({
  model_key: key,
  display_name: name,
});
const catalog = (...keys: string[]) => ({ models: keys.map((key) => wire(key)) });
const catalogOf = (models: WireModel[], successors: Successor[] | null = null) => ({
  models,
  model_successors: successors,
});
const listed = (key: string, displayName: string = key) =>
  ({ key, label: displayName, displayName }) as ChatModel;
const assignmentsOf = (agent: string) =>
  ({
    ...Object.fromEntries(AGENT_SLOTS.map((slot) => [slot, ""])),
    agent,
  }) as Record<AgentSlot, string>;
const notices = () => useThreadDelistedNoticeStore.getState().byThread;

describe("chat model fallback after delisting", () => {
  beforeEach(() => {
    getAgent.mockReset();
    useThreadDelistedNoticeStore.setState({ byThread: {} });
    useModelNameMemoryStore.setState({ names: {} });
    useModelStore.setState({
      models: [],
      modelSuccessors: {},
      selectedModelKey: "recent",
      modelByThread: { "thread-a": "gone", "thread-b": "recent" },
      effortByModel: {},
      assignments: assignmentsOf("agent-model"),
      fallbackModels: [],
      catalogStatus: "idle",
    });
  });

  it("re-pins a delisted thread to the chat fallback model, not the last used one", async () => {
    getAgent.mockResolvedValue(catalog("first", "agent-model", "recent"));

    await useModelStore.getState().loadModels();

    const state = useModelStore.getState();
    expect(state.selectedModelKey).toBe("recent");
    expect(state.modelByThread).toEqual({ "thread-a": "agent-model", "thread-b": "recent" });
    expect(resolveThreadModelKey(state, "thread-a")).toBe("agent-model");
    expect(notices()).toEqual({ "thread-a": { from: "gone", to: "agent-model" } });
  });

  it("moves the last used default and every delisted thread with it", async () => {
    useModelStore.setState({ selectedModelKey: "gone" });
    getAgent.mockResolvedValue(catalog("first", "agent-model"));

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().selectedModelKey).toBe("agent-model");
    expect(notices()).toEqual({
      "thread-a": { from: "gone", to: "agent-model" },
      "thread-b": { from: "recent", to: "agent-model" },
      [NEW_THREAD_DRAFT_KEY]: { from: "gone", to: "agent-model" },
    });
  });

  it("prefers the catalog successor over everything else", async () => {
    getAgent.mockResolvedValue(
      catalogOf(
        [wire("agent-model"), wire("recent"), wire("next")],
        [{ from_model_key: "gone", to_model_key: "next" }],
      ),
    );

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelSuccessors).toEqual({ gone: "next" });
    expect(useModelStore.getState().modelByThread["thread-a"]).toBe("next");
    expect(notices()["thread-a"]).toEqual({ from: "gone", to: "next" });
  });

  it("ignores a successor that is not in the catalog", async () => {
    getAgent.mockResolvedValue(
      catalogOf(
        [wire("agent-model"), wire("recent")],
        [{ from_model_key: "gone", to_model_key: "missing" }],
      ),
    );

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelSuccessors).toEqual({});
    expect(useModelStore.getState().modelByThread["thread-a"]).toBe("agent-model");
  });

  it("then a visible model with the same display name (trimmed, case-insensitive)", async () => {
    useModelStore.setState({ models: [listed("gone", "Model G"), listed("recent")] });
    getAgent.mockResolvedValue(
      catalogOf([wire("agent-model"), wire("recent"), wire("g-v2", "  model g ")]),
    );

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelByThread["thread-a"]).toBe("g-v2");
  });

  it("uses the remembered display name after a restart", async () => {
    useModelNameMemoryStore.setState({ names: { gone: "Model G" } });
    getAgent.mockResolvedValue(
      catalogOf([wire("agent-model"), wire("recent"), wire("g-v2", "MODEL G")]),
    );

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelByThread["thread-a"]).toBe("g-v2");
    // 这次目录的显示名也记下来了。
    expect(useModelNameMemoryStore.getState().names["g-v2"]).toBe("MODEL G");
  });

  it("then the user fallback chain", async () => {
    useModelStore.setState({
      assignments: assignmentsOf(""),
      fallbackModels: ["missing", "second"],
    });
    getAgent.mockResolvedValue(catalog("first", "second", "recent"));

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelByThread["thread-a"]).toBe("second");
  });

  it("keeps the delisted key and asks the user to pick when nothing can take over", async () => {
    useModelStore.setState({ selectedModelKey: "gone", assignments: assignmentsOf("") });
    getAgent.mockResolvedValue(catalog("first", "second"));

    await useModelStore.getState().loadModels();

    const state = useModelStore.getState();
    // 不再落到目录第一项。
    expect(state.selectedModelKey).toBe("gone");
    expect(state.modelByThread["thread-a"]).toBe("gone");
    expect(notices()["thread-a"]).toEqual({ from: "gone", to: "" });
    expect(notices()[NEW_THREAD_DRAFT_KEY]).toEqual({ from: "gone", to: "" });
  });

  it("does not re-raise a dismissed no-fallback notice on the next refresh", async () => {
    useModelStore.setState({ assignments: assignmentsOf("") });
    getAgent.mockResolvedValue(catalog("first", "recent"));
    await useModelStore.getState().loadModels();
    expect(notices()["thread-a"]).toEqual({ from: "gone", to: "" });

    useThreadDelistedNoticeStore.getState().dismiss("thread-a");
    await useModelStore.getState().loadModels();

    expect(notices()["thread-a"]).toBeUndefined();
  });

  it("an empty last-used default still gets the chat fallback model without a notice", async () => {
    useModelStore.setState({ selectedModelKey: "", modelByThread: {} });
    getAgent.mockResolvedValue(catalog("first", "agent-model"));

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().selectedModelKey).toBe("agent-model");
    expect(notices()).toEqual({});
  });

  it("does not report anything when the selection is still listed", async () => {
    useModelStore.setState({ modelByThread: { "thread-b": "recent" } });
    getAgent.mockResolvedValue(catalog("recent"));

    await useModelStore.getState().loadModels();

    expect(notices()).toEqual({});
  });

  it("an unavailable catalog keeps everything and reports nothing", async () => {
    getAgent.mockRejectedValue(new Error("offline"));

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState().modelByThread).toEqual({
      "thread-a": "gone",
      "thread-b": "recent",
    });
    expect(notices()).toEqual({});
  });
});
