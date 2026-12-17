/**
 * 模型属性（P-015 / 用户 12-13 15:31）：上下文窗口、最大输出（P-040b）和价格。查不到就在模型行上显示「未填写」，
 * 点开当场填；填的值存进模型配置，并记进 `config.user_overrides`，以后刷新模型不会覆盖。
 *
 * 线上形状：窗口是 `config.context_window`，最大输出是 `config.max_output_tokens`；价格是模型的 `pricing`
 * 子对象（MH `config_loader.py` §3.5，`pricing_mode=per_token`，价格是十进制字符串，单位固定「每百万 tokens」）。
 */
import { readableModelName } from "../../components/Chat/modelCascaderGroups";
import { formatContextWindow } from "../../components/Chat/modelSelectorFormatting";
import type { MeModel, MePricing } from "./meCoreTypes";
import { ME_PRICE_SOURCE, type MePriceSource } from "./mePriceSource";

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/** 和选模型下拉一致（`modelRowNames`）：友好名为主，API 原名作副标题；没有友好名时按 API 名排一个可读的。 */
export function meModelRowNames(model: MeModel): { title: string; apiName: string | null } {
  const upstream = model.config?.provider_model_name;
  const apiName = typeof upstream === "string" && upstream ? upstream : model.model_id;
  const friendly = model.display_name;
  const hasFriendly =
    Boolean(friendly) && !sameName(friendly, model.model_id) && !sameName(friendly, apiName);
  const title = hasFriendly ? (friendly as string) : readableModelName(apiName);
  return { title, apiName: sameName(title, apiName) ? null : apiName };
}

/** 窗口没填时，压缩按这个值估算（维护者 12-13 代定）。 */
export const ME_ESTIMATED_CONTEXT_WINDOW = 128_000;
/** MH `_LLM_INT_RANGES.context_window`。 */
export const ME_CONTEXT_WINDOW_MIN = 1024;
export const ME_CONTEXT_WINDOW_MAX = 10_000_000;

export const ME_CONTEXT_FIELD = "context_window";
export const ME_USER_OVERRIDES_FIELD = "user_overrides";

/** MH `_LLM_INT_RANGES.max_output_tokens`。 */
export const ME_MAX_OUTPUT_MIN = 1;
export const ME_MAX_OUTPUT_MAX = 1_000_000;
export const ME_MAX_OUTPUT_FIELD = "max_output_tokens";

/**
 * MH 模型视图的 `max_output_tokens_source`（用户 14:00 拍板的取值顺序）：用户填的 > 能力表 >
 * 必须带 max_tokens 的协议按窗口一半；可以不带的协议不发，由服务商决定。
 */
export const ME_OUTPUT_SOURCE = {
  USER: "user",
  TABLE: "table",
  CONTEXT_HALF: "context_half",
  UPSTREAM_DEFAULT: "upstream_default",
} as const;

export const ME_PRICING_MODE_PER_TOKEN = "per_token";
export const ME_PRICE_FIELD = {
  INPUT: "price_per_million_input_tokens",
  OUTPUT: "price_per_million_output_tokens",
  CACHE_READ: "price_per_million_cache_read_input_tokens",
  /** 缓存写入价（5 分钟；MH 已有字段名，和用量列 cache_creation_input_tokens 同一个词）。 */
  CACHE_CREATION: "price_per_million_cache_creation_input_tokens",
  /** 1 小时缓存写入价（MH 已有字段名）。 */
  CACHE_CREATION_1H: "price_per_million_cache_creation_1h_input_tokens",
} as const;
/** 手填价格记进 `config.user_overrides` 的名字：以后的价格同步跳过这个模型。 */
export const ME_PRICING_FIELD = "pricing";
/** 模型条目 `config` 里存服务商列表价格的键（见 `model-config/meUpstreamPrice`）。 */
export const ME_UPSTREAM_PRICING_FIELD = "upstream_pricing";

export const ME_CURRENCY = { CNY: "CNY", USD: "USD" } as const;
export const ME_CURRENCIES = [ME_CURRENCY.CNY, ME_CURRENCY.USD] as const;
const CURRENCY_SYMBOL: Record<string, string> = { CNY: "¥", USD: "$" };

/** 和 MH 的 `_DECIMAL_PATTERN` 一致：非负十进制，最多 10 位小数。 */
const DECIMAL_RE = /^\d+(\.\d{1,10})?$/;

/** 模型行上可以点开填写的两项。 */
export const ME_ATTR_KIND = { CONTEXT: "context", PRICE: "price" } as const;
export type MeAttrKind = (typeof ME_ATTR_KIND)[keyof typeof ME_ATTR_KIND];

export const ME_ATTR_SOURCE = { MANUAL: "manual", OFFICIAL: "official" } as const;
export type MeAttrSource = (typeof ME_ATTR_SOURCE)[keyof typeof ME_ATTR_SOURCE];

export interface MeModelPrice {
  currency: string;
  input: string;
  output: string;
  cacheRead: string | null;
  source: Exclude<MePriceSource, typeof ME_PRICE_SOURCE.UNKNOWN>;
}

function overridesOf(model: MeModel): string[] {
  const names = model.config?.[ME_USER_OVERRIDES_FIELD];
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
}

const positiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

const priceText = (value: unknown): string | null =>
  typeof value === "string" && DECIMAL_RE.test(value.trim())
    ? value.trim()
    : typeof value === "number" && value >= 0
      ? String(value)
      : null;

export function contextWindowOf(model: MeModel): number | null {
  return positiveInt(model.config?.[ME_CONTEXT_FIELD]);
}

export function contextSourceOf(model: MeModel): MeAttrSource | null {
  return overridesOf(model).includes(ME_CONTEXT_FIELD) ? ME_ATTR_SOURCE.MANUAL : null;
}

/** 条目上写着的最大输出（手填的，或刷新时从能力表写进来的）。 */
export function maxOutputOf(model: MeModel): number | null {
  return positiveInt(model.config?.[ME_MAX_OUTPUT_FIELD]);
}

/** 和 MH 判 source 同一个规则：user_overrides 里列了才算手填，有值没列算官方能力表。 */
export function maxOutputSourceOf(model: MeModel): MeAttrSource | null {
  if (!maxOutputOf(model)) return null;
  return overridesOf(model).includes(ME_MAX_OUTPUT_FIELD)
    ? ME_ATTR_SOURCE.MANUAL
    : ME_ATTR_SOURCE.OFFICIAL;
}

export type MeOutputDefault =
  | { kind: typeof ME_OUTPUT_SOURCE.TABLE | typeof ME_OUTPUT_SOURCE.CONTEXT_HALF; tokens: number }
  | { kind: typeof ME_OUTPUT_SOURCE.UPSTREAM_DEFAULT };

/**
 * 没填最大输出时实际用的值，按 MH 给的来源显示。窗口一半按当前窗口现算（`context` 是正在填的窗口，
 * 没填按已存的，都没有按估算值），和 MH 同一个规则；MH 没给来源（老版本）返回 null。
 */
export function outputDefaultOf(model: MeModel, context: number | null): MeOutputDefault | null {
  const source = model.max_output_tokens_source;
  const effective = positiveInt(model.effective_max_output_tokens);
  if (source === ME_OUTPUT_SOURCE.TABLE && effective) return { kind: source, tokens: effective };
  if (source === ME_OUTPUT_SOURCE.UPSTREAM_DEFAULT) return { kind: source };
  if (source === ME_OUTPUT_SOURCE.CONTEXT_HALF) {
    const window = context ?? contextWindowOf(model) ?? ME_ESTIMATED_CONTEXT_WINDOW;
    return { kind: source, tokens: Math.floor(window / 2) };
  }
  return null;
}

/** 输入价和输出价都有才算定了价；只有一项的按没定价处理（花费算不出来）。 */
export function priceOf(model: MeModel): MeModelPrice | null {
  const pricing = model.pricing;
  if (!pricing || (pricing.pricing_mode && pricing.pricing_mode !== ME_PRICING_MODE_PER_TOKEN)) {
    return null;
  }
  const input = priceText(pricing[ME_PRICE_FIELD.INPUT]);
  const output = priceText(pricing[ME_PRICE_FIELD.OUTPUT]);
  if (input === null || output === null) return null;
  // 没记手填、也没存过服务商价的（配置文件里手写、老版本价格表写的）也算手填，刷新时不覆盖。
  const upstream = !isManualPrice(model) && model.config?.[ME_UPSTREAM_PRICING_FIELD] != null;
  return {
    currency: typeof pricing.currency === "string" ? pricing.currency : ME_CURRENCY.CNY,
    input,
    output,
    cacheRead: priceText(pricing[ME_PRICE_FIELD.CACHE_READ]),
    source: upstream ? ME_PRICE_SOURCE.UPSTREAM : ME_PRICE_SOURCE.MANUAL,
  };
}

/** 价格块标题后面写的来源；没定价写「未知」。 */
export const priceSourceOf = (model: MeModel): MePriceSource =>
  priceOf(model)?.source ?? ME_PRICE_SOURCE.UNKNOWN;

/** `user_overrides` 里记了 "pricing"：用户在界面上改过价格。 */
export const isManualPrice = (model: MeModel) => overridesOf(model).includes(ME_PRICING_FIELD);

const isKnownCurrency = (code: string | null | undefined): code is string =>
  Boolean(code && (ME_CURRENCIES as readonly string[]).includes(code));

/**
 * 新填价格默认的币种：这家服务商已有价格用的币种；一个价格都没有时跟官网价格表走（`fallback`，
 * Anthropic 是 USD），表里也没有才人民币。
 */
export function defaultCurrencyOf(models: MeModel[], fallback?: string | null): string {
  for (const model of models) {
    const currency = priceOf(model)?.currency;
    if (isKnownCurrency(currency)) return currency;
  }
  return isKnownCurrency(fallback) ? fallback : ME_CURRENCY.CNY;
}

/** 上下文长度缩写，和对话模型选择器同一个函数（`formatContextWindow`）；不到 1000 的原样写。 */
export function tokensLabel(tokens: number): string {
  return tokens >= 1000 ? (formatContextWindow(tokens) ?? String(tokens)) : String(tokens);
}

export const currencySymbol = (currency: string) => CURRENCY_SYMBOL[currency] ?? `${currency} `;

/** 用户输入的 token 数：支持 128000、128k、1m；超出范围返回 null。 */
function parseTokensInput(text: string, min: number, max: number): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(text.replace(/,/g, ""));
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const scale = unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1;
  const value = Math.round(Number(match[1]) * scale);
  return value >= min && value <= max ? value : null;
}

/** 窗口，范围照 MH。 */
export const parseContextInput = (text: string) =>
  parseTokensInput(text, ME_CONTEXT_WINDOW_MIN, ME_CONTEXT_WINDOW_MAX);

/** 最大输出，范围照 MH。 */
export const parseMaxOutputInput = (text: string) =>
  parseTokensInput(text, ME_MAX_OUTPUT_MIN, ME_MAX_OUTPUT_MAX);

export const isPriceInput = (text: string) => DECIMAL_RE.test(text.trim());

function withOverride(model: MeModel, field: string): string[] {
  const overrides = overridesOf(model);
  return overrides.includes(field) ? overrides : [...overrides, field];
}

/** 窗口、最大输出这类整数配置项：写值并记进 user_overrides。 */
function intFieldPatchOf(model: MeModel, field: string, tokens: number) {
  return { config: { [field]: tokens, [ME_USER_OVERRIDES_FIELD]: withOverride(model, field) } };
}

export const contextPatchOf = (model: MeModel, tokens: number): Record<string, unknown> =>
  intFieldPatchOf(model, ME_CONTEXT_FIELD, tokens);

/**
 * 价格整份替换（MH：`pricing` 与 `config` 同级）；`pricing` 记进 user_overrides，以后刷新回填价格时跳过。
 * 只写这几项：思考 token 按输出价算，不单独设字段（用户 12-13）。
 */
export function pricePatchOf(
  model: MeModel,
  input: { currency: string; input: string; output: string; cacheRead: string },
): { pricing: MePricing; config: Record<string, unknown> } {
  const pricing: MePricing = {
    pricing_mode: ME_PRICING_MODE_PER_TOKEN,
    currency: input.currency,
    [ME_PRICE_FIELD.INPUT]: input.input.trim(),
    [ME_PRICE_FIELD.OUTPUT]: input.output.trim(),
  };
  if (input.cacheRead.trim()) pricing[ME_PRICE_FIELD.CACHE_READ] = input.cacheRead.trim();
  return pricingPatchOf(model, pricing);
}

/** 整份 pricing（含分档 / 谷时，见 `mePricingForm`）替换，并记进 user_overrides。 */
export function pricingPatchOf(
  model: MeModel,
  pricing: MePricing,
): { pricing: MePricing; config: Record<string, unknown> } {
  return { pricing, config: { [ME_USER_OVERRIDES_FIELD]: withOverride(model, ME_PRICING_FIELD) } };
}

/**
 * 模型详情页一次保存上下文、最大输出和价格（P-024 / P-040b）：只带改了的项，合成一个 PATCH；
 * user_overrides 在已有项上增删，免得后写的那项把先写的标记冲掉。
 * `clearMaxOutput`：最大输出清空 = 删掉手填、回到默认（MH 的 config 按键合并，值为 null 即删除）。
 * `restorePrice`：「改回服务商价格」——写服务商价，并从 user_overrides 去掉 "pricing"（以后刷新照常跟服务商走）。
 */
export function modelAttrsPatchOf(
  model: MeModel,
  change: {
    tokens: number | null;
    maxOutput?: number | null;
    clearMaxOutput?: boolean;
    price: MePricing | null;
    restorePrice?: MePricing | null;
  },
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const config: Record<string, unknown> = {};
  const overrides = new Set(overridesOf(model));
  if (change.restorePrice) {
    patch[ME_PRICING_FIELD] = change.restorePrice;
    overrides.delete(ME_PRICING_FIELD);
  } else if (change.price) {
    patch[ME_PRICING_FIELD] = change.price;
    overrides.add(ME_PRICING_FIELD);
  }
  if (change.tokens !== null) {
    config[ME_CONTEXT_FIELD] = change.tokens;
    overrides.add(ME_CONTEXT_FIELD);
  }
  if (change.clearMaxOutput) {
    config[ME_MAX_OUTPUT_FIELD] = null;
    overrides.delete(ME_MAX_OUTPUT_FIELD);
  } else if (change.maxOutput != null) {
    config[ME_MAX_OUTPUT_FIELD] = change.maxOutput;
    overrides.add(ME_MAX_OUTPUT_FIELD);
  }
  const priced = Boolean(change.price || change.restorePrice);
  if (!priced && Object.keys(config).length === 0) return patch;
  return {
    ...patch,
    config: { ...config, [ME_USER_OVERRIDES_FIELD]: overrides.size > 0 ? [...overrides] : null },
  };
}
