/**
 * 服务商列表自带的价格（Q-422 / Q-557，用户 12-15）：随包价格表已删，价格只有三种来源——
 * 服务商列表、手填、未知。
 *
 * - 发现模型结果里的 `upstream_pricing.normalized`（`{currency, input, output, cache_read?}`，每百万 tokens，
 *   十进制字符串，MH 按服务商声明的单位换算，币种不换）是服务商列表给的价。
 * - 每次拿到就存一份在模型条目的 `config.upstream_pricing`（再加 `fetched_at`）：「改回服务商价格」和以后
 *   每天核对 /models 共用这一份。运行时 MH 不读它。
 * - 不是手填的（`user_overrides` 里没有 "pricing"）同时把它写进 `pricing`；手填的只更新存档，不动价格。
 * - 价格和存档的一样就不写；`fetched_at` 只在价格变了时更新，免得每次刷新都 PATCH 一遍。
 */
import type { MeModel, MePricing } from "../meCoreTypes";
import {
  ME_PRICE_FIELD,
  ME_PRICING_FIELD,
  ME_PRICING_MODE_PER_TOKEN,
  ME_UPSTREAM_PRICING_FIELD,
  isManualPrice,
  isPriceInput,
} from "../meModelAttrs";
import type { MeDiscoveredModel } from "./mePresetTypes";

/** 服务商列表给的价（MH `NormalizedPrice`）。 */
export interface MeUpstreamPrice {
  currency: string;
  input: string;
  output: string;
  cache_read?: string;
}

/** 存档：服务商价 + 这份价格第一次拿到（或上次变了）的时间。 */
export interface MeUpstreamPriceRecord extends MeUpstreamPrice {
  fetched_at: string;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const price = (value: unknown): string | null =>
  typeof value === "string" && isPriceInput(value) ? value.trim() : null;

/** 形状不对（缺价、不是十进制串、币种不是三位大写）的一律当没有，不猜。 */
function upstreamPriceFrom(value: unknown): MeUpstreamPrice | null {
  const item = record(value);
  if (!item) return null;
  const currency = typeof item.currency === "string" ? item.currency : "";
  const input = price(item.input);
  const output = price(item.output);
  if (!CURRENCY_RE.test(currency) || input === null || output === null) return null;
  const out: MeUpstreamPrice = { currency, input, output };
  const cacheRead = price(item.cache_read);
  if (cacheRead !== null) out.cache_read = cacheRead;
  return out;
}

/** 发现结果里这个模型的服务商价；列表没带价返回 null。 */
export function discoveredPriceOf(model: MeDiscoveredModel): MeUpstreamPrice | null {
  return upstreamPriceFrom(record(model.upstream_pricing)?.normalized);
}

/** 模型条目上存着的服务商价；没存过返回 null。 */
export function savedUpstreamPriceOf(model: MeModel): MeUpstreamPriceRecord | null {
  const raw = model.config?.[ME_UPSTREAM_PRICING_FIELD];
  const priced = upstreamPriceFrom(raw);
  const fetchedAt = record(raw)?.fetched_at;
  return priced && typeof fetchedAt === "string" ? { ...priced, fetched_at: fetchedAt } : null;
}

/** 服务商价 → 模型的 `pricing`（只有这几项，没有分档和谷时）。 */
export function pricingOfUpstream(item: MeUpstreamPrice): MePricing {
  const pricing: MePricing = {
    pricing_mode: ME_PRICING_MODE_PER_TOKEN,
    currency: item.currency,
    [ME_PRICE_FIELD.INPUT]: item.input,
    [ME_PRICE_FIELD.OUTPUT]: item.output,
  };
  if (item.cache_read) pricing[ME_PRICE_FIELD.CACHE_READ] = item.cache_read;
  return pricing;
}

function sameCachePrice(a: MeUpstreamPrice, b: MeUpstreamPrice): boolean {
  if ((a.cache_read === undefined) !== (b.cache_read === undefined)) return false;
  return a.cache_read === undefined || Number(a.cache_read) === Number(b.cache_read);
}

function sameUpstreamPrice(a: MeUpstreamPrice, b: MeUpstreamPrice): boolean {
  return (
    a.currency === b.currency &&
    Number(a.input) === Number(b.input) &&
    Number(a.output) === Number(b.output) &&
    sameCachePrice(a, b)
  );
}

/** 现在的 `pricing` 是不是就是这份服务商价（只比这几项，带分档 / 谷时的不算）。 */
function pricingMatches(model: MeModel, item: MeUpstreamPrice): boolean {
  const current = record(model.pricing);
  if (!current || current.context_gradient || current.time_bands) return false;
  if (current.pricing_mode && current.pricing_mode !== ME_PRICING_MODE_PER_TOKEN) return false;
  const seen = upstreamPriceFrom({
    currency: current.currency,
    input: current[ME_PRICE_FIELD.INPUT],
    output: current[ME_PRICE_FIELD.OUTPUT],
    cache_read: current[ME_PRICE_FIELD.CACHE_READ],
  });
  return (
    seen !== null &&
    sameUpstreamPrice(seen, item) &&
    !current[ME_PRICE_FIELD.CACHE_CREATION] &&
    !current[ME_PRICE_FIELD.CACHE_CREATION_1H]
  );
}

/**
 * 拿到服务商价以后这个已存模型要写的补丁（`pricing` 与 `config` 同级）；不用写返回 null。
 * 列表这次没带价：什么都不动（存档留着，价格不清）。
 */
export function upstreamPricePatchOf(
  discovered: MeDiscoveredModel,
  saved: MeModel,
  now: () => string = () => new Date().toISOString(),
): Record<string, unknown> | null {
  const item = discoveredPriceOf(discovered);
  if (!item) return null;
  const patch: Record<string, unknown> = {};
  const archived = savedUpstreamPriceOf(saved);
  if (!archived || !sameUpstreamPrice(archived, item)) {
    patch.config = { [ME_UPSTREAM_PRICING_FIELD]: { ...item, fetched_at: now() } };
  }
  if (followsUpstream(saved, archived) && !pricingMatches(saved, item)) {
    patch[ME_PRICING_FIELD] = pricingOfUpstream(item);
  }
  return Object.keys(patch).length ? patch : null;
}

/**
 * 价格跟着服务商走：没手填，并且要么还没价、要么现在的价就是从服务商列表来的（存过档）。
 * 没存档又已经有价的（配置文件里手写、老版本价格表写的）界面算手填，这里也不覆盖。
 */
function followsUpstream(saved: MeModel, archived: MeUpstreamPriceRecord | null): boolean {
  return !isManualPrice(saved) && (saved.pricing == null || archived !== null);
}
