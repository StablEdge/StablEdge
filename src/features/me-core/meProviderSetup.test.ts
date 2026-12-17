import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeKey, MeModel, MeProvider, MeProviderType } from "./meCoreTypes";

const api = vi.hoisted(() => ({
  createProvider: vi.fn(async (_body: Record<string, unknown>) => ({})),
  createKey: vi.fn(async (_provider: string, _keyRef: string) => ({})),
  createModel: vi.fn(async (_body: Record<string, unknown>) => ({})),
  meKeySet: vi.fn(async (_provider: string, _slot: string, _secret: string) => true),
  testProvider: vi.fn(async (_id: string) => ({ ok: true, latency_ms: 12 })),
  listKeys: vi.fn(async (_provider: string): Promise<MeKey[]> => []),
  deleteProvider: vi.fn(async (_id: string) => undefined),
  listProviderModels: vi.fn(async (_provider: string): Promise<MeModel[]> => []),
  deleteModel: vi.fn(async (_id: string) => undefined),
  meKeyDelete: vi.fn(async (_provider: string, _slot: string) => undefined),
  trustOrigins: vi.fn(async (_keyRef: string, _origins: string[]) => ({})),
}));

vi.mock("./meCoreApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./meCoreApi")>()),
  ...api,
}));

const {
  meKeyRef,
  parseMeKeyRef,
  removeMeProvider,
  saveMeProviderKey,
  setupMeProvider,
  trustProviderOrigin,
  MeSetupError,
} = await import("./meProviderSetup");
const { MeConfigError } = await import("./meCoreApi");
const { basicFields, configFromValues, fieldOfIssuePath, suggestModelId, suggestProviderId } =
  await import("./meSchemaFields");
const { blockedOrigins, providerTrustFallback, testFailure } = await import("./meProviderStatus");

const llmType: MeProviderType = {
  type: "openai_compatible",
  label: "OpenAI compatible",
  modalities: ["llm"],
  default_base_url: null,
  default_auth_style: "bearer",
  provider_schema: {
    required: ["base_url"],
    properties: {
      base_url: { type: "string", "x-group": "basic", "x-order": 10 },
      timeout_seconds: { type: "integer", "x-group": "basic", "x-order": 20 },
      extra_headers: { type: "object", "x-group": "advanced" },
    },
  },
  model_schema: {
    properties: { provider_model_name: { type: "string", "x-group": "basic", "x-order": 10 } },
  },
};

const input = {
  type: llmType,
  id: "acme",
  name: "",
  config: { base_url: "https://api.example.test" },
  secret: " sk-test ",
  modelId: "acme-chat",
  upstreamField: "provider_model_name",
  upstreamModel: "chat-1",
};

beforeEach(() => vi.clearAllMocks());

describe("setupMeProvider", () => {
  it("creates the provider with a keychain ref, stores the key, adds the model, then tests", async () => {
    const result = await setupMeProvider(input);
    expect(api.createProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "acme",
        // 没填名字存类型 id，不存死某种语言的类型名（维护者 12-14 定）。
        name: "openai_compatible",
        initial_key: { key_ref: "keychain:acme/1" },
      }),
    );
    expect(api.meKeySet).toHaveBeenCalledWith("acme", "1", "sk-test");
    expect(api.createModel).toHaveBeenCalledWith({
      model_id: "acme-chat",
      provider_id: "acme",
      modality: "llm",
      config: { provider_model_name: "chat-1" },
    });
    expect(api.createProvider.mock.invocationCallOrder[0]).toBeLessThan(
      api.meKeySet.mock.invocationCallOrder[0],
    );
    expect(result).toEqual({ ok: true, latency_ms: 12 });
  });

  it("stops at the failing step and reports which one", async () => {
    api.meKeySet.mockRejectedValueOnce(new Error("keychain locked"));
    const error = await setupMeProvider(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MeSetupError);
    expect((error as InstanceType<typeof MeSetupError>).step).toBe("key");
    expect(api.createModel).not.toHaveBeenCalled();
  });

  it("does not test voice providers", async () => {
    const voice = { ...llmType, modalities: ["voice"] };
    expect(await setupMeProvider({ ...input, type: voice })).toBeNull();
    expect(api.testProvider).not.toHaveBeenCalled();
  });
});

describe("saveMeProviderKey", () => {
  const key = (keyRef: string) => ({ key_ref: keyRef }) as MeKey;

  it("replaces the secret in place when the provider already has an app-managed key", async () => {
    expect(
      await saveMeProviderKey("acme", [key("env:ACME_KEY"), key("keychain:acme/3")], "new"),
    ).toBe("keychain:acme/3");
    expect(api.meKeySet).toHaveBeenCalledWith("acme", "3", "new");
    expect(api.createKey).not.toHaveBeenCalled();
  });

  it("adds slot 1 to the config when there is no app-managed key", async () => {
    expect(await saveMeProviderKey("acme", [key("env:ACME_KEY")], "new")).toBe("keychain:acme/1");
    expect(api.meKeySet).toHaveBeenCalledWith("acme", "1", "new");
    expect(api.createKey).toHaveBeenCalledWith("acme", "keychain:acme/1");
  });
});

describe("trustProviderOrigin", () => {
  const key = (keyRef: string, status: string, enabled = true) =>
    ({ key_ref: keyRef, status, enabled }) as MeKey;
  const origin = "https://api.example.test";

  it("trusts the core's origin for the keys still pending", async () => {
    api.listKeys.mockResolvedValueOnce([
      key("keychain:acme/1", "pending_trust"),
      key("keychain:acme/2", "ok"),
    ]);
    expect(await trustProviderOrigin("acme", origin)).toBe(1);
    expect(api.trustOrigins).toHaveBeenCalledWith("keychain:acme/1", [origin]);
    expect(api.trustOrigins).toHaveBeenCalledTimes(1);
  });

  it("falls back to every enabled key when none is flagged", async () => {
    api.listKeys.mockResolvedValueOnce([
      key("keychain:acme/1", "ok"),
      key("keychain:acme/2", "ok", false),
    ]);
    expect(await trustProviderOrigin("acme", origin)).toBe(1);
    expect(api.trustOrigins).toHaveBeenCalledWith("keychain:acme/1", [origin]);
  });
});

describe("removeMeProvider", () => {
  it("deletes the provider, then only the keychain entries this app wrote for it", async () => {
    api.listKeys.mockResolvedValueOnce([
      { key_ref: "keychain:acme/1" },
      { key_ref: "keychain:other/1" },
      { key_ref: "env:ACME_KEY" },
    ] as MeKey[]);
    api.meKeyDelete.mockRejectedValueOnce(new Error("locked"));
    await removeMeProvider("acme");
    expect(api.deleteProvider).toHaveBeenCalledWith("acme");
    expect(api.meKeyDelete).toHaveBeenCalledTimes(1);
    expect(api.meKeyDelete).toHaveBeenCalledWith("acme", "1");
  });

  it("deletes the provider's models first, because the core refuses a provider that still has models (P-006)", async () => {
    api.listProviderModels.mockResolvedValueOnce([
      { model_id: "m1" },
      { model_id: "m2" },
    ] as MeModel[]);
    const order: string[] = [];
    api.deleteModel.mockImplementation(async (id: string) => void order.push(`model:${id}`));
    api.deleteProvider.mockImplementationOnce(
      async (id: string) => void order.push(`provider:${id}`),
    );
    await removeMeProvider("acme");
    expect(api.listProviderModels).toHaveBeenCalledWith("acme");
    expect(order).toEqual(["model:m1", "model:m2", "provider:acme"]);
  });

  it("stops before deleting the provider when a model delete fails", async () => {
    api.listProviderModels.mockResolvedValueOnce([{ model_id: "m1" }] as MeModel[]);
    api.deleteModel.mockRejectedValueOnce(new Error("conflict"));
    api.deleteProvider.mockClear();
    await expect(removeMeProvider("acme")).rejects.toThrow("conflict");
    expect(api.deleteProvider).not.toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("round-trips key refs and rejects other forms", () => {
    expect(parseMeKeyRef(meKeyRef("acme", "2"))).toEqual(["acme", "2"]);
    expect(parseMeKeyRef("env:X")).toBeNull();
    expect(parseMeKeyRef("keychain:acme/")).toBeNull();
  });

  it("keeps basic and required flat fields in x-order and builds config", () => {
    const fields = basicFields(llmType.provider_schema);
    expect(fields.map((f) => f.name)).toEqual(["base_url", "timeout_seconds"]);
    expect(configFromValues(fields, { base_url: " https://x ", timeout_seconds: "30" })).toEqual({
      base_url: "https://x",
      timeout_seconds: 30,
    });
  });

  it("suggests ids that pass the core rules", () => {
    expect(suggestProviderId("OpenAI Compatible", new Set(["openai-compatible"]))).toBe(
      "openai-compatible-2",
    );
    expect(suggestModelId("org/model v2")).toBe("org-model-v2");
    expect(fieldOfIssuePath("/config/base_url")).toBe("base_url");
    expect(fieldOfIssuePath("/id")).toBe("id");
  });

  it("lists blocked origins only while trust is pending", () => {
    const provider = {
      status: "pending_trust",
      last_error: { blocked: [{ key_ref: "keychain:acme/1", origin: "https://api.example.test" }] },
    } as MeProvider;
    expect(blockedOrigins(provider)).toHaveLength(1);
    expect(blockedOrigins({ ...provider, status: "ok" })).toEqual([]);
    expect(providerTrustFallback(provider)).toBeNull();
  });

  it("falls back to the provider origin when trust is pending without blocked entries", () => {
    const provider = {
      status: "pending_trust",
      last_error: null,
      effective_origin: "https://api.example.test",
    } as MeProvider;
    expect(providerTrustFallback(provider)).toEqual({ origin: "https://api.example.test" });
    expect(providerTrustFallback({ ...provider, effective_origin: " " })).toEqual({ origin: null });
    expect(providerTrustFallback({ ...provider, status: "ok" })).toBeNull();
  });

  it("turns a failed test request into a failed result", () => {
    const failed = testFailure(
      new MeConfigError(404, { error_code: "NOT_FOUND", message: "gone" }),
    );
    expect(failed).toEqual({ ok: false, error: { category: "NOT_FOUND", message: "gone" } });
    expect(testFailure("boom").error?.message).toBe("boom");
  });
});
