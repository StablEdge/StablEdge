import { describe, expect, it } from "vitest";
import { formatContextWindow } from "../../components/Chat/modelSelectorFormatting";
import type { MeModel } from "./meCoreTypes";
import {
  ME_CONTEXT_FIELD,
  ME_CURRENCY,
  ME_PRICE_FIELD,
  ME_USER_OVERRIDES_FIELD,
  contextPatchOf,
  contextSourceOf,
  contextWindowOf,
  defaultCurrencyOf,
  maxOutputOf,
  maxOutputSourceOf,
  meModelRowNames,
  modelAttrsPatchOf,
  outputDefaultOf,
  parseContextInput,
  parseMaxOutputInput,
  pricePatchOf,
  priceOf,
  priceSourceOf,
  tokensLabel,
} from "./meModelAttrs";

const model = (over: Partial<MeModel> = {}): MeModel => ({
  model_id: "m",
  provider_id: "p",
  enabled: true,
  revision: "r",
  ...over,
});

describe("meModelAttrs", () => {
  it("没有窗口时返回 null，手填的标来源", () => {
    expect(contextWindowOf(model())).toBeNull();
    const filled = model({ config: { context_window: 65536, user_overrides: ["context_window"] } });
    expect(contextWindowOf(filled)).toBe(65536);
    expect(contextSourceOf(filled)).toBe("manual");
  });

  it("解析 128K / 1m / 逗号，超出核心范围的拒绝", () => {
    expect(parseContextInput("128K")).toBe(128_000);
    expect(parseContextInput("1m")).toBe(1_000_000);
    expect(parseContextInput("65,536")).toBe(65_536);
    expect(parseContextInput("100")).toBeNull();
    expect(parseContextInput("abc")).toBeNull();
  });

  it("写窗口时把字段记进 user_overrides，不重复、不丢已有项", () => {
    const patch = contextPatchOf(model({ config: { user_overrides: ["has_thinking"] } }), 128_000);
    expect(patch).toEqual({
      config: {
        [ME_CONTEXT_FIELD]: 128_000,
        [ME_USER_OVERRIDES_FIELD]: ["has_thinking", "context_window"],
      },
    });
  });

  it("最大输出：范围 1..1M，和窗口一起改时 user_overrides 取并集（P-040b）", () => {
    expect(parseMaxOutputInput("8k")).toBe(8000);
    expect(parseMaxOutputInput("100")).toBe(100);
    expect(parseMaxOutputInput("0")).toBeNull();
    expect(parseMaxOutputInput("2m")).toBeNull();
    expect(maxOutputOf(model({ config: { max_output_tokens: 32768 } }))).toBe(32768);
    expect(maxOutputSourceOf(model({ config: { max_output_tokens: 32768 } }))).toBe("official");
    expect(
      maxOutputSourceOf(
        model({ config: { max_output_tokens: 8000, user_overrides: ["max_output_tokens"] } }),
      ),
    ).toBe("manual");
    expect(maxOutputSourceOf(model())).toBeNull();
    const patch = modelAttrsPatchOf(model({ config: { user_overrides: ["has_thinking"] } }), {
      tokens: 200_000,
      maxOutput: 64_000,
      price: null,
    });
    expect(patch).toEqual({
      config: {
        context_window: 200_000,
        max_output_tokens: 64_000,
        user_overrides: ["has_thinking", "context_window", "max_output_tokens"],
      },
    });
  });

  it("清空最大输出：值写 null（MH 按键删除），user_overrides 去掉它、保留其他项", () => {
    const manual = model({
      config: { max_output_tokens: 2000, user_overrides: ["has_thinking", "max_output_tokens"] },
    });
    expect(modelAttrsPatchOf(manual, { tokens: null, clearMaxOutput: true, price: null })).toEqual({
      config: { max_output_tokens: null, user_overrides: ["has_thinking"] },
    });
    const only = model({
      config: { max_output_tokens: 2000, user_overrides: ["max_output_tokens"] },
    });
    expect(modelAttrsPatchOf(only, { tokens: null, clearMaxOutput: true, price: null })).toEqual({
      config: { max_output_tokens: null, user_overrides: null },
    });
    expect(modelAttrsPatchOf(only, { tokens: null, price: null })).toEqual({});
  });

  it("没填最大输出时按 MH 给的来源显示默认值，窗口一半按当前窗口现算", () => {
    const half = model({
      config: { context_window: 200_000 },
      effective_max_output_tokens: 100_000,
      max_output_tokens_source: "context_half",
    });
    expect(outputDefaultOf(half, null)).toEqual({ kind: "context_half", tokens: 100_000 });
    expect(outputDefaultOf(half, 64_000)).toEqual({ kind: "context_half", tokens: 32_000 });
    expect(outputDefaultOf(model({ max_output_tokens_source: "context_half" }), null)).toEqual({
      kind: "context_half",
      tokens: 64_000,
    });
    expect(
      outputDefaultOf(
        model({ effective_max_output_tokens: 16384, max_output_tokens_source: "table" }),
        null,
      ),
    ).toEqual({ kind: "table", tokens: 16384 });
    expect(outputDefaultOf(model({ max_output_tokens_source: "upstream_default" }), null)).toEqual({
      kind: "upstream_default",
    });
    expect(outputDefaultOf(model(), null)).toBeNull();
  });

  it("价格来源三种：服务商列表（有存档且没手填）、手填、未知（没定价）", () => {
    const pricing = {
      pricing_mode: "per_token",
      currency: "USD",
      [ME_PRICE_FIELD.INPUT]: "1",
      [ME_PRICE_FIELD.OUTPUT]: "2",
    };
    const archive = {
      currency: "USD",
      input: "1",
      output: "2",
      fetched_at: "2026-12-15T00:00:00Z",
    };
    expect(priceSourceOf(model())).toBe("unknown");
    expect(priceSourceOf(model({ pricing: { currency: "USD" } }))).toBe("unknown");
    expect(priceSourceOf(model({ pricing, config: { upstream_pricing: archive } }))).toBe(
      "upstream",
    );
    expect(
      priceSourceOf(
        model({ pricing, config: { upstream_pricing: archive, user_overrides: ["pricing"] } }),
      ),
    ).toBe("manual");
    // 没存档的价（配置文件手写、老价格表写的）算手填。
    expect(priceSourceOf(model({ pricing: { ...pricing, note: "https://x" } }))).toBe("manual");
  });

  it("改回服务商价格：写服务商价，user_overrides 去掉 pricing，其余项保留", () => {
    const restorePrice = {
      pricing_mode: "per_token",
      currency: "USD",
      [ME_PRICE_FIELD.INPUT]: "1",
    };
    const kept = model({ config: { user_overrides: ["pricing", "context_window"] } });
    expect(modelAttrsPatchOf(kept, { tokens: null, price: null, restorePrice })).toEqual({
      pricing: restorePrice,
      config: { [ME_USER_OVERRIDES_FIELD]: ["context_window"] },
    });
    const only = model({ config: { user_overrides: ["pricing"] } });
    expect(modelAttrsPatchOf(only, { tokens: null, price: null, restorePrice })).toEqual({
      pricing: restorePrice,
      config: { [ME_USER_OVERRIDES_FIELD]: null },
    });
  });

  it("价格只有输入输出都有才算定价；手填的标手填，缓存价可选", () => {
    expect(priceOf(model({ pricing: { pricing_mode: "per_token", currency: "CNY" } }))).toBeNull();
    const { pricing, config } = pricePatchOf(
      model({ config: { user_overrides: ["context_window"] } }),
      {
        currency: ME_CURRENCY.USD,
        input: "3",
        output: "15",
        cacheRead: "",
      },
    );
    expect(pricing[ME_PRICE_FIELD.CACHE_READ]).toBeUndefined();
    expect(config).toEqual({ [ME_USER_OVERRIDES_FIELD]: ["context_window", "pricing"] });
    expect(priceOf(model({ pricing }))?.source).toBe("manual");
    const price = priceOf(model({ pricing, config }));
    expect(price).toMatchObject({
      currency: "USD",
      input: "3",
      output: "15",
      cacheRead: null,
      source: "manual",
    });
  });

  it("默认币种跟这家已有价格走，没有就人民币", () => {
    expect(defaultCurrencyOf([model()])).toBe("CNY");
    const usd = pricePatchOf(model(), {
      currency: "USD",
      input: "1",
      output: "2",
      cacheRead: "0.1",
    }).pricing;
    expect(defaultCurrencyOf([model(), model({ pricing: usd })])).toBe("USD");
  });

  it("友好名为主、API 名作副标题，和下拉一致", () => {
    const named = meModelRowNames(
      model({ model_id: "glm-5.4-2", config: { provider_model_name: "glm-5.4" } }),
    );
    expect(named.apiName).toBe("glm-5.4");
    expect(named.title).not.toBe("glm-5.4-2");
    const friendly = meModelRowNames(
      model({ display_name: "智谱 GLM", config: { provider_model_name: "glm-5.4" } }),
    );
    expect(friendly).toEqual({ title: "智谱 GLM", apiName: "glm-5.4" });
  });

  it("窗口显示成 K / M，和对话模型选择器同一个函数", () => {
    expect(tokensLabel(1_000_000)).toBe("1M");
    expect(tokensLabel(1_048_576)).toBe("1M");
    expect(tokensLabel(131_072)).toBe("128K");
    expect(tokensLabel(65_536)).toBe("64K");
    expect(tokensLabel(1_024_000)).toBe("1M");
    expect(tokensLabel(128_000)).toBe("128K");
    expect(tokensLabel(500)).toBe("500");
    expect(tokensLabel(1_048_576)).toBe(formatContextWindow(1_048_576));
  });
});
