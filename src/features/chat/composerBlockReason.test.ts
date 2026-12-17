import { afterEach, describe, expect, it, vi } from "vitest";
import { useModelStore, type ChatModel } from "../../stores/modelStore";
import { isModelBlockReason, refreshModelForSend } from "./composerBlockReason";

const model = (key: string): ChatModel => ({ key, label: key, displayName: key }) as ChatModel;
const initial = useModelStore.getState();

afterEach(() => useModelStore.setState(initial, true));

describe("refreshModelForSend", () => {
  it("falls back to the default model once the stale thread pin is pruned", async () => {
    useModelStore.setState({
      models: [model("old")],
      selectedModelKey: "old",
      modelByThread: { t1: "gone" },
      catalogStatus: "ready",
      loadModels: vi.fn(async () => {
        useModelStore.setState({
          models: [model("new")],
          selectedModelKey: "new",
          modelByThread: {},
          catalogStatus: "ready",
        });
      }),
    });

    await expect(refreshModelForSend("t1")).resolves.toEqual({
      ok: true,
      modelKey: "new",
      effort: null,
    });
  });

  it("reports the remaining block reason when the catalog is still unavailable", async () => {
    useModelStore.setState({
      models: [],
      catalogStatus: "unavailable",
      loadModels: vi.fn(async () => undefined),
    });

    await expect(refreshModelForSend("t1")).resolves.toEqual({
      ok: false,
      reason: "model_unavailable",
      catalogStatus: "unavailable",
    });
  });
});

describe("isModelBlockReason", () => {
  it("treats only model catalog reasons as recoverable", () => {
    expect(isModelBlockReason("model_unavailable")).toBe(true);
    expect(isModelBlockReason("model_unselected")).toBe(true);
    expect(isModelBlockReason("quota_exhausted")).toBe(false);
    expect(isModelBlockReason(null)).toBe(false);
  });
});
