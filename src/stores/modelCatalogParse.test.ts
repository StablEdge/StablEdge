import { describe, expect, it } from "vitest";
import { isToolCapable } from "./modelCatalog";
import { parseModelCatalog, parseModelSuccessors } from "./modelCatalogParse";

const models = [{ key: "a" }, { key: "b" }, { key: "c" }];

describe("parseModelSuccessors", () => {
  it("treats a missing, null or non-array field as no successors", () => {
    expect(parseModelSuccessors(undefined, models)).toEqual({});
    expect(parseModelSuccessors(null, models)).toEqual({});
    expect(parseModelSuccessors({ from_model_key: "x", to_model_key: "a" }, models)).toEqual({});
    expect(parseModelSuccessors([], models)).toEqual({});
  });

  it("keeps entries whose target is in the catalog, trimming keys", () => {
    expect(
      parseModelSuccessors(
        [
          { from_model_key: " old ", to_model_key: " a " },
          { from_model_key: "gone", to_model_key: "b" },
        ],
        models,
      ),
    ).toEqual({ old: "a", gone: "b" });
  });

  it("drops malformed entries, unknown targets, self links and later duplicates", () => {
    expect(
      parseModelSuccessors(
        [
          null,
          "x",
          { from_model_key: 1, to_model_key: "a" },
          { from_model_key: "x", to_model_key: "" },
          { from_model_key: "x", to_model_key: "missing" },
          { from_model_key: "a", to_model_key: "a" },
          { from_model_key: "x", to_model_key: "b" },
          { from_model_key: "x", to_model_key: "c" },
        ],
        models,
      ),
    ).toEqual({ x: "b" });
  });
});

describe("parseModelCatalog", () => {
  it("maps models, drops auto and blank keys, and resolves successors against them", () => {
    const parsed = parseModelCatalog({
      models: [
        { model_key: " a ", display_name: "Model A" },
        { model_key: "auto", display_name: "Auto" },
        { model_key: "  ", display_name: "Blank" },
        { model_key: "b", display_name: "" },
      ],
      model_successors: [
        { from_model_key: "old", to_model_key: "b" },
        { from_model_key: "older", to_model_key: "auto" },
      ],
    });
    expect(parsed.models.map((model) => [model.key, model.displayName])).toEqual([
      ["a", "Model A"],
      ["b", "b"],
    ]);
    expect(parsed.successors).toEqual({ old: "b" });
  });

  it("reads brand and cache TTLs from capabilities (P-013)", () => {
    const [full, blank, odd] = parseModelCatalog({
      models: [
        {
          model_key: "a",
          display_name: "A",
          capabilities: {
            brand: { id: " Doubao ", name: "豆包" },
            prompt_cache_ttls: ["5m", "1h", 3, ""],
            prompt_cache_ttl_default: "5m",
          },
        },
        {
          model_key: "b",
          display_name: "B",
          capabilities: { brand: null, prompt_cache_ttls: [], prompt_cache_ttl_default: null },
        },
        {
          model_key: "c",
          display_name: "C",
          capabilities: {
            brand: { id: "x" },
            prompt_cache_ttls: "5m",
            prompt_cache_ttl_default: "1h",
          },
        },
      ],
    }).models;
    expect(full.brand).toEqual({ id: "doubao", name: "豆包" });
    expect(full.promptCacheTtls).toEqual(["5m", "1h"]);
    expect(full.promptCacheTtlDefault).toBe("5m");
    expect(blank.brand).toBeUndefined();
    expect(blank.promptCacheTtls).toEqual([]);
    expect(blank.promptCacheTtlDefault).toBeUndefined();
    // 形状不对：品牌缺 name 当不知道；ttls 不是数组当没给。
    expect(odd.brand).toBeUndefined();
    expect(odd.promptCacheTtls).toBeUndefined();
  });

  it("ignores a brand outside capabilities", () => {
    const [model] = parseModelCatalog({
      models: [
        { model_key: "a", display_name: "A", brand: { id: "qwen", name: "通义千问" } } as never,
      ],
    }).models;
    expect(model.brand).toBeUndefined();
  });

  it("drops a default TTL that is not among the offered ones", () => {
    const [model] = parseModelCatalog({
      models: [
        {
          model_key: "a",
          display_name: "A",
          capabilities: { prompt_cache_ttls: ["5m"], prompt_cache_ttl_default: "1h" },
        },
      ],
    }).models;
    expect(model.promptCacheTtls).toEqual(["5m"]);
    expect(model.promptCacheTtlDefault).toBeUndefined();
  });

  it("marks models that declare no chat capability (P-034); undeclared stays capable", () => {
    const models = parseModelCatalog({
      models: [
        { model_key: "no-chat", display_name: "N", capabilities: { chat: false } },
        { model_key: "embed", display_name: "E", modality: "embedding" },
        { model_key: "chat", display_name: "C", capabilities: { chat: true } },
        { model_key: "unknown", display_name: "U", capabilities: { chat: null } },
        {
          model_key: "zero-out",
          display_name: "Z",
          capabilities: { max_output_tokens: 0 } as never,
        },
      ],
    }).models;
    expect(models.map((model) => model.chatCapable)).toEqual([
      false,
      false,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("marks models that declare no tool support (P-038); undeclared stays capable", () => {
    const models = parseModelCatalog({
      models: [
        { model_key: "no-tools", display_name: "N", capabilities: { tools: false } },
        { model_key: "tools", display_name: "T", capabilities: { tools: true } },
        { model_key: "unknown", display_name: "U", capabilities: { tools: null } },
        { model_key: "bare", display_name: "B" },
      ],
    }).models;
    expect(models.map((model) => model.toolCapable)).toEqual([
      false,
      undefined,
      undefined,
      undefined,
    ]);
    expect(models.map(isToolCapable)).toEqual([false, true, true, true]);
  });

  it("handles an empty response", () => {
    expect(parseModelCatalog(null)).toEqual({ models: [], successors: {} });
    expect(parseModelCatalog({})).toEqual({ models: [], successors: {} });
  });
});
