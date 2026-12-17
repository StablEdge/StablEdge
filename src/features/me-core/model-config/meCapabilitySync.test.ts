import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeModel } from "../meCoreTypes";
import type { MeDiscoveredModel } from "./mePresetTypes";

const patchModel = vi.fn();
vi.mock("../meCoreApi", () => ({ patchModel: (...args: unknown[]) => patchModel(...args) }));

const { capabilityPatchOf, savedModelPatchOf, syncSavedModels } =
  await import("./meCapabilitySync");
const { bulkInputOf } = await import("./mePresetSetup");

const EFFORTS = [{ id: "low", display_name: "Low" }];

const legacy = (extra: Partial<MeDiscoveredModel> = {}): MeDiscoveredModel => ({
  id: "m",
  label: "m",
  kind: "chat",
  context_window: 65536,
  capabilities: { tools: true, vision: false, thinking: true },
  configured_as: "m",
  ...extra,
});

const rich = (extra: Partial<MeDiscoveredModel> = {}): MeDiscoveredModel =>
  legacy({
    max_output_tokens: null,
    input_modalities: null,
    supports_thinking_disabled: false,
    thinking_forced: true,
    default_thinking: true,
    thinking_efforts: EFFORTS,
    ...extra,
  });

const saved = (config: Record<string, unknown>): MeModel => ({
  model_id: "m",
  provider_id: "p",
  enabled: true,
  config: { provider_model_name: "m", ...config },
  revision: "r1",
});

describe("bulkInputOf", () => {
  it("老核心的结果只写三项（老写入接口拒收多余字段）", () => {
    expect(bulkInputOf(legacy())).toEqual({
      provider_model_name: "m",
      context_window: 65536,
      is_multimodal: false,
      has_thinking: true,
    });
  });

  it("新核心的结果写全非 null 的能力字段", () => {
    expect(bulkInputOf(rich())).toEqual({
      provider_model_name: "m",
      context_window: 65536,
      is_multimodal: false,
      has_thinking: true,
      supports_tools: true,
      supports_thinking_disabled: false,
      thinking_forced: true,
      default_thinking: true,
      thinking_efforts: EFFORTS,
    });
  });
});

describe("capabilityPatchOf", () => {
  it("只补和已存不同的字段，跳过用户手改过的", () => {
    const patch = capabilityPatchOf(
      rich(),
      saved({
        context_window: 65536,
        has_thinking: true,
        thinking_forced: false,
        user_overrides: ["thinking_forced"],
      }),
    );
    expect(patch).toEqual({
      is_multimodal: false,
      supports_tools: true,
      supports_thinking_disabled: false,
      default_thinking: true,
      thinking_efforts: EFFORTS,
    });
  });

  it("都一样时不写", () => {
    const model = rich();
    const config = bulkInputOf(model) as unknown as Record<string, unknown>;
    expect(capabilityPatchOf(model, saved(config))).toBeNull();
  });
});

describe("savedModelPatchOf", () => {
  it("能力和服务商价合成一个 PATCH，config 合并", () => {
    const price = { currency: "USD", input: "1", output: "2" };
    const patch = savedModelPatchOf(rich({ upstream_pricing: { normalized: price } }), saved({}));
    expect(patch?.pricing).toMatchObject({ currency: "USD", price_per_million_input_tokens: "1" });
    expect(patch?.config).toMatchObject({
      thinking_forced: true,
      upstream_pricing: { ...price, fetched_at: expect.any(String) },
    });
  });
});

describe("syncSavedModels", () => {
  beforeEach(() => patchModel.mockReset());

  it("刚加的模型（结果里还没标 configured_as）按上游名对上", async () => {
    patchModel.mockResolvedValue({});
    const fresh: MeModel = { ...saved({}), model_id: "m-1", config: { provider_model_name: "x" } };
    await syncSavedModels([rich({ id: "x", configured_as: null })], [fresh]);
    expect(patchModel).toHaveBeenCalledTimes(1);
    expect(patchModel.mock.calls[0][0]).toBe("m-1");
  });

  it("只补已配置的模型，一个失败不挡其他", async () => {
    patchModel.mockRejectedValueOnce(new Error("boom")).mockResolvedValue({});
    const two: MeModel = { ...saved({}), model_id: "n" };
    const patched = await syncSavedModels(
      [rich(), rich({ id: "n", configured_as: "n" }), rich({ id: "x", configured_as: null })],
      [saved({}), two],
    );
    expect(patchModel).toHaveBeenCalledTimes(2);
    expect(patchModel.mock.calls[1][0]).toBe("n");
    expect(patchModel.mock.calls[1][1]).toMatchObject({ config: { thinking_forced: true } });
    expect(patched).toEqual(["n"]);
  });
});
