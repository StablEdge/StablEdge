import { describe, expect, it } from "vitest";
import { defaultCurrencyOf } from "./meModelAttrs";
import {
  ME_OFF_PEAK_MODE,
  discountValue,
  emptyTier,
  hasCache1hPrice,
  newOffPeak,
  parseTierMax,
  pricingExtrasOf,
  pricingFormOf,
  pricingOfForm,
  validatePricingForm,
  type MePricingForm,
} from "./mePricingForm";

const tier = (max: string, input: string, output: string) => ({
  ...emptyTier(),
  max,
  input,
  output,
});

function tiered(): MePricingForm {
  return {
    currency: "CNY",
    tiers: [tier("128K", "0.8", "2"), tier("256K", "2.4", "20"), tier("", "4.8", "48")],
    offPeak: null,
  };
}

describe("mePricingForm", () => {
  it("单档：顶层四个价，缓存写入用 cache_creation 名", () => {
    const form: MePricingForm = {
      currency: "USD",
      tiers: [{ ...emptyTier(), input: "4", output: "20", cacheRead: "0.2", cacheCreation: "5" }],
      offPeak: null,
    };
    expect(validatePricingForm(form)).toBeNull();
    expect(pricingOfForm(form)).toEqual({
      pricing_mode: "per_token",
      currency: "USD",
      price_per_million_input_tokens: "4",
      price_per_million_output_tokens: "20",
      price_per_million_cache_read_input_tokens: "0.2",
      price_per_million_cache_creation_input_tokens: "5",
    });
  });

  it("分档：顶层抄第一档，最后一档上限 null，读回一致", () => {
    const pricing = pricingOfForm(tiered());
    expect(pricing.price_per_million_input_tokens).toBe("0.8");
    const bands = (pricing.context_gradient as { bands: Record<string, unknown>[] }).bands;
    expect(bands.map((b) => b.max_context_tokens)).toEqual([128_000, 256_000, null]);
    expect(bands.map((b) => b.band_id)).toEqual(["tier_1", "tier_2", "tier_3"]);
    expect(pricingFormOf(pricing, "USD")).toEqual(tiered());
  });

  it("分档校验：中间档不能空、上限要递增", () => {
    const form = tiered();
    form.tiers[1].max = "";
    expect(validatePricingForm(form)).toEqual({ code: "tierMaxRequired", tier: 2 });
    form.tiers[1].max = "100K";
    expect(validatePricingForm(form)).toEqual({ code: "tierMaxOrder", tier: 2 });
    form.tiers[1].max = "abc";
    expect(validatePricingForm(form)).toEqual({ code: "tierMaxInvalid", tier: 2 });
  });

  it("上限写法", () => {
    expect(parseTierMax("32K")).toBe(32_000);
    expect(parseTierMax("1m")).toBe(1_000_000);
    expect(parseTierMax("128,000")).toBe(128_000);
    expect(parseTierMax("0")).toBeNull();
  });

  it("谷时折扣：多时段 + 工作日，24:00 写成 MH 认的形状，往返一致，摘要 5 折", () => {
    const form: MePricingForm = {
      currency: "CNY",
      tiers: [tier("", "2", "8")],
      offPeak: {
        ...newOffPeak(),
        multiplier: "0.5",
        windows: [
          { start: "00:00", end: "09:00", days: [1, 2, 3, 4, 5] },
          { start: "18:00", end: "24:00", days: [1, 2, 3, 4, 5] },
          { start: "00:00", end: "24:00", days: [6, 7] },
        ],
      },
    };
    expect(validatePricingForm(form)).toBeNull();
    const pricing = pricingOfForm(form);
    const band = (pricing.time_bands as { timezone: string; bands: Record<string, unknown>[] })
      .bands[0];
    expect(band.windows).toEqual([
      { start: "00:00", end: "09:00", weekdays: [1, 2, 3, 4, 5] },
      { start: "18:00", end: "00:00", weekdays: [1, 2, 3, 4, 5] },
      { start: "00:00", end: "12:00", weekdays: [6, 7] },
      { start: "12:00", end: "00:00", weekdays: [6, 7] },
    ]);
    expect(band.multiplier).toBe("0.5");
    expect(band.price_per_million_input_tokens).toBeUndefined();
    expect(pricingFormOf(pricing, "CNY")).toEqual(form);
    expect(pricingExtrasOf(pricing)).toEqual({
      tiered: false,
      offPeakMultiplier: "0.5",
      offPeakPrice: false,
    });
    expect(discountValue("0.5", 10)).toBe("5");
    expect(discountValue("0.75", 10)).toBe("7.5");
    expect(discountValue("0.5", 100)).toBe("50");
    expect(discountValue("0.333", 100)).toBe("33.3");
    expect(discountValue("0.5", Number.NaN)).toBe("50");
    expect(discountValue("1.5", 10)).toBeNull();
  });

  it("谷时校验：重叠、起止相同、倍率越界、分档只能用折扣", () => {
    const base: MePricingForm = {
      currency: "CNY",
      tiers: [tier("", "2", "8")],
      offPeak: { ...newOffPeak(), multiplier: "0.5" },
    };
    const off = base.offPeak!;
    off.windows = [
      { start: "22:00", end: "08:00", days: null },
      { start: "07:00", end: "09:00", days: null },
    ];
    expect(validatePricingForm(base)).toEqual({ code: "timeOverlap" });
    off.windows = [{ start: "08:00", end: "08:00", days: null }];
    expect(validatePricingForm(base)).toEqual({ code: "timeSame" });
    off.windows = [{ start: "24:00", end: "08:00", days: null }];
    expect(validatePricingForm(base)).toEqual({ code: "timeInvalid" });
    off.windows = [{ start: "08:00", end: "24:30", days: null }];
    expect(validatePricingForm(base)).toEqual({ code: "timeInvalid" });
    off.windows = [{ start: "00:00", end: "24:00", days: null }];
    expect(validatePricingForm(base)).toBeNull();
    off.windows = [
      { start: "00:00", end: "24:00", days: [6] },
      { start: "22:00", end: "24:00", days: [6] },
    ];
    expect(validatePricingForm(base)).toEqual({ code: "timeOverlap" });
    off.windows = [
      { start: "18:00", end: "00:00", days: [5] },
      { start: "00:00", end: "12:00", days: [6] },
    ];
    expect(validatePricingForm(base)).toBeNull();
    off.multiplier = "11";
    expect(validatePricingForm(base)).toEqual({ code: "multiplierInvalid" });
    off.multiplier = "0";
    expect(validatePricingForm(base)).toEqual({ code: "multiplierInvalid" });
    const withTiers = { ...tiered(), offPeak: { ...off, mode: ME_OFF_PEAK_MODE.PRICE } };
    expect(validatePricingForm(withTiers)).toEqual({ code: "offPeakTieredPrice" });
  });

  it("谷时价：至少填一个，没填的不写", () => {
    const form: MePricingForm = {
      currency: "CNY",
      tiers: [tier("", "2", "8")],
      offPeak: {
        ...newOffPeak(),
        mode: ME_OFF_PEAK_MODE.PRICE,
        windows: [{ start: "22:00", end: "08:00", days: null }],
      },
    };
    expect(validatePricingForm(form)).toEqual({ code: "offPeakPriceRequired" });
    form.offPeak!.input = "1";
    expect(validatePricingForm(form)).toBeNull();
    const band = (pricingOfForm(form).time_bands as { bands: Record<string, unknown>[] }).bands[0];
    expect(band.price_per_million_input_tokens).toBe("1");
    expect(band.multiplier).toBeUndefined();
    expect(band.price_per_million_output_tokens).toBeUndefined();
  });

  it("1 小时写入价：读写都带上，分档时每档一份；填了才算有", () => {
    const pricing = {
      pricing_mode: "per_token",
      currency: "USD",
      price_per_million_input_tokens: "5",
      price_per_million_output_tokens: "25",
      price_per_million_cache_creation_input_tokens: "6.25",
      price_per_million_cache_creation_1h_input_tokens: "10",
    };
    const form = pricingFormOf(pricing, "CNY");
    expect(form.tiers[0]).toMatchObject({ cacheCreation: "6.25", cacheCreation1h: "10" });
    expect(hasCache1hPrice(form)).toBe(true);
    expect(pricingOfForm(form)).toEqual(pricing);
    const tiered = {
      ...form,
      tiers: [
        { ...form.tiers[0], max: "200K" },
        { ...emptyTier(), input: "1", output: "2", cacheCreation1h: "3" },
      ],
    };
    const bands = (pricingOfForm(tiered).context_gradient as { bands: Record<string, unknown>[] })
      .bands;
    expect(bands.map((b) => b.price_per_million_cache_creation_1h_input_tokens)).toEqual([
      "10",
      "3",
    ]);
    expect(hasCache1hPrice(pricingFormOf(null, "CNY"))).toBe(false);
  });

  it("默认币种：没价格时跟传进来的币种走（服务商价存档里的）", () => {
    expect(defaultCurrencyOf([], "USD")).toBe("USD");
    expect(defaultCurrencyOf([], null)).toBe("CNY");
  });
});
