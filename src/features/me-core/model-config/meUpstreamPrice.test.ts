import { describe, expect, it } from "vitest";
import type { MeModel } from "../meCoreTypes";
import type { MeDiscoveredModel } from "./mePresetTypes";
import {
  discoveredPriceOf,
  pricingOfUpstream,
  savedUpstreamPriceOf,
  upstreamPricePatchOf,
} from "./meUpstreamPrice";

const NOW = "2026-12-15T08:00:00.000Z";
const now = () => NOW;

const discovered = (normalized: unknown): MeDiscoveredModel => ({
  id: "deepseek/deepseek-v3.2",
  label: "DeepSeek V3.2",
  kind: "chat",
  context_window: null,
  capabilities: {},
  configured_as: "m",
  upstream_pricing: normalized === undefined ? null : { normalized },
});

const PRICE = { currency: "USD", input: "0.28", output: "0.42", cache_read: "0.028" };
const PRICING = pricingOfUpstream(PRICE);

const saved = (over: Partial<MeModel> = {}, config: Record<string, unknown> = {}): MeModel => ({
  model_id: "m",
  provider_id: "or",
  enabled: true,
  revision: "r",
  ...over,
  config: { provider_model_name: "deepseek/deepseek-v3.2", ...config },
});

describe("discoveredPriceOf", () => {
  it("只认形状完整的 normalized，缺价、坏币种、非十进制串都当没有", () => {
    expect(discoveredPriceOf(discovered(PRICE))).toEqual(PRICE);
    expect(discoveredPriceOf(discovered(undefined))).toBeNull();
    expect(discoveredPriceOf(discovered(null))).toBeNull();
    expect(discoveredPriceOf(discovered({ ...PRICE, output: undefined }))).toBeNull();
    expect(discoveredPriceOf(discovered({ ...PRICE, currency: "usd" }))).toBeNull();
    expect(discoveredPriceOf(discovered({ ...PRICE, input: "1e-6" }))).toBeNull();
    const { cache_read: _, ...plain } = PRICE;
    expect(discoveredPriceOf(discovered({ ...plain, cache_read: "x" }))).toEqual(plain);
  });
});

describe("upstreamPricePatchOf", () => {
  it("新模型：写价格和存档", () => {
    expect(upstreamPricePatchOf(discovered(PRICE), saved(), now)).toEqual({
      pricing: PRICING,
      config: { upstream_pricing: { ...PRICE, fetched_at: NOW } },
    });
  });

  it("和存档、价格都一样时不写（不因为时间戳重写）", () => {
    const model = saved(
      { pricing: PRICING },
      { upstream_pricing: { ...PRICE, input: "0.280", fetched_at: "old" } },
    );
    expect(upstreamPricePatchOf(discovered(PRICE), model, now)).toBeNull();
  });

  it("手填的：只更新存档，不动价格", () => {
    const manual = { ...PRICING, price_per_million_input_tokens: "9" };
    const model = saved(
      { pricing: manual },
      { user_overrides: ["pricing"], upstream_pricing: { ...PRICE, fetched_at: "old" } },
    );
    expect(upstreamPricePatchOf(discovered({ ...PRICE, output: "0.5" }), model, now)).toEqual({
      config: { upstream_pricing: { ...PRICE, output: "0.5", fetched_at: NOW } },
    });
  });

  it("服务商改价：跟着改价格和存档", () => {
    const model = saved(
      { pricing: PRICING },
      { upstream_pricing: { ...PRICE, fetched_at: "old" } },
    );
    const next = { ...PRICE, input: "0.3" };
    expect(upstreamPricePatchOf(discovered(next), model, now)).toEqual({
      pricing: pricingOfUpstream(next),
      config: { upstream_pricing: { ...next, fetched_at: NOW } },
    });
  });

  it("没存档却已有价（配置文件手写、老价格表写的）：只存档，不覆盖价格", () => {
    const model = saved({ pricing: { ...PRICING, note: "https://old" } });
    expect(upstreamPricePatchOf(discovered(PRICE), model, now)).toEqual({
      config: { upstream_pricing: { ...PRICE, fetched_at: NOW } },
    });
  });

  it("列表这次没带价：什么都不动", () => {
    const model = saved(
      { pricing: PRICING },
      { upstream_pricing: { ...PRICE, fetched_at: "old" } },
    );
    expect(upstreamPricePatchOf(discovered(undefined), model, now)).toBeNull();
  });
});

describe("savedUpstreamPriceOf", () => {
  it("存档缺 fetched_at 或价格不全时当没存", () => {
    expect(savedUpstreamPriceOf(saved({}, { upstream_pricing: { ...PRICE } }))).toBeNull();
    expect(
      savedUpstreamPriceOf(saved({}, { upstream_pricing: { currency: "USD", fetched_at: "t" } })),
    ).toBeNull();
    expect(
      savedUpstreamPriceOf(saved({}, { upstream_pricing: { ...PRICE, fetched_at: "t" } })),
    ).toEqual({ ...PRICE, fetched_at: "t" });
  });
});
