import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, DAB_ERROR_CODE, DabHttpError } from "../entities/errors";

const { getAgent } = vi.hoisted(() => ({ getAgent: vi.fn() }));
vi.mock("../api/client", () => ({
  apiClient: { getAgent },
}));
vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(),
}));

import { useModelStore } from "./modelStore";

describe("model catalog fail-closed state", () => {
  beforeEach(() => {
    getAgent.mockReset();
    useModelStore.setState({
      models: [{ key: "old", label: "Old", displayName: "Old" }],
      selectedModelKey: "old",
      effortByModel: {},
      catalogStatus: "idle",
      lastErrorCode: null,
      loading: false,
    });
  });

  it("does not downgrade to auto when policy lookup is unavailable", async () => {
    getAgent.mockRejectedValue(
      new DabHttpError(
        503,
        createDabErrorDetail(DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE, "unavailable", {
          retryable: true,
        }),
      ),
    );

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState()).toMatchObject({
      models: [{ key: "old" }],
      selectedModelKey: "old",
      catalogStatus: "unavailable",
      lastErrorCode: DAB_ERROR_CODE.MODEL_POLICY_UNAVAILABLE,
    });
  });

  it("selects the first authorized model when nothing was selected yet", async () => {
    useModelStore.setState({ selectedModelKey: "" });
    getAgent.mockResolvedValue({
      models: [{ model_key: "new", display_name: "New" }],
    });

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState()).toMatchObject({
      selectedModelKey: "new",
      catalogStatus: "ready",
      lastErrorCode: null,
    });
  });

  it("keeps a delisted selection without a fallback landing instead of picking the first model", async () => {
    // 0.4.6-2：后继 → 同名 → 对话兜底 → 兜底链都落空时保留原 key，由提示让用户自己选。
    getAgent.mockResolvedValue({
      models: [{ model_key: "new", display_name: "New" }],
    });

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState()).toMatchObject({
      models: [{ key: "new" }],
      selectedModelKey: "old",
      catalogStatus: "ready",
      lastErrorCode: null,
    });
  });

  it("keeps an empty allowlist fail-closed instead of inventing auto", async () => {
    getAgent.mockResolvedValue({ models: [] });

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState()).toMatchObject({
      models: [],
      catalogStatus: "empty",
      lastErrorCode: DAB_ERROR_CODE.MODEL_NOT_ASSIGNED,
    });
  });

  it("drops legacy auto case-insensitively and trims real catalog keys", async () => {
    useModelStore.setState({ selectedModelKey: "" });
    getAgent.mockResolvedValue({
      models: [
        { model_key: " AuTo ", display_name: "Auto" },
        { model_key: " real-model ", display_name: "Real" },
      ],
    });

    await useModelStore.getState().loadModels();

    expect(useModelStore.getState()).toMatchObject({
      models: [{ key: "real-model" }],
      selectedModelKey: "real-model",
      catalogStatus: "ready",
    });
  });
});
