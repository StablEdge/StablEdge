import { beforeEach, describe, expect, it } from "vitest";
import {
  fallbackCandidates,
  normalizeDisplayName,
  resolveFallbackLanding,
  sameNameModelKey,
  type FallbackOrderInput,
} from "./modelFallbackOrder";
import { useModelNameMemoryStore } from "./modelNameMemoryStore";

const model = (key: string, displayName: string = key) => ({ key, displayName });

const base = (overrides: Partial<FallbackOrderInput> = {}): FallbackOrderInput => ({
  models: [model("succ"), model("twin", "Model G"), model("slot"), model("chain")],
  successors: { gone: "succ" },
  previousModels: [model("gone", "  model g ")],
  agentSlot: "slot",
  fallbackChain: ["chain"],
  ...overrides,
});

beforeEach(() => {
  useModelNameMemoryStore.setState({ names: {} });
});

describe("normalizeDisplayName", () => {
  it("trims and ignores case", () => {
    expect(normalizeDisplayName("  Model G ")).toBe("model g");
  });
});

describe("fallbackCandidates", () => {
  it("orders successor, same name, chat slot, fallback chain", () => {
    expect(fallbackCandidates("gone", base())).toEqual(["succ", "twin", "slot", "chain"]);
    expect(resolveFallbackLanding("gone", base())).toBe("succ");
  });

  it("dedupes, drops the original key and anything outside the catalog", () => {
    const input = base({
      successors: { gone: "slot" },
      agentSlot: " slot ",
      fallbackChain: ["gone", "missing", "slot", "chain"],
    });
    expect(fallbackCandidates("gone", input)).toEqual(["slot", "twin", "chain"]);
  });

  it("skips models that declare no chat capability (P-034)", () => {
    const input = base({
      models: [{ ...model("succ"), chatCapable: false }, model("slot"), model("chain")],
    });
    expect(fallbackCandidates("gone", input)).toEqual(["slot", "chain"]);
  });

  it("returns an empty landing when nothing can take over", () => {
    const input = base({
      models: [model("other")],
      successors: {},
      previousModels: [],
      agentSlot: "",
      fallbackChain: [],
    });
    expect(fallbackCandidates("gone", input)).toEqual([]);
    expect(resolveFallbackLanding("gone", input)).toBe("");
  });
});

describe("sameNameModelKey", () => {
  it("uses the current catalog name when the model is still listed", () => {
    const input = base({ models: [model("gone", "Model G"), model("twin", "MODEL G")] });
    expect(sameNameModelKey("gone", input)).toBe("twin");
  });

  it("falls back to the remembered name when there is no previous catalog", () => {
    useModelNameMemoryStore.setState({ names: { gone: "Model G" } });
    expect(sameNameModelKey("gone", base({ previousModels: [] }))).toBe("twin");
  });

  it("picks the first match in catalog order and none without a known name", () => {
    const input = base({
      models: [model("first", "model g"), model("second", "Model G")],
    });
    expect(sameNameModelKey("gone", input)).toBe("first");
    expect(sameNameModelKey("unknown", input)).toBe("");
  });
});
