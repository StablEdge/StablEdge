/**
 * 价格表单（P-024 ②）：单档、按上下文长度分档、谷时段。
 *
 * 线上形状（`pricing_mode=per_token`，价格是十进制字符串，每百万 tokens）：
 * - 顶层价格 = 第一档的镜像，由这里的保存逻辑抄写（界面上不单独改）；缓存写入分 5 分钟、1 小时两个价；
 * - `context_gradient.bands[{band_id, display_name, max_context_tokens, 价格…}]`：上限严格递增，
 *   只有最后一档可以写 null（「以上」，不封顶）；按 ≤ 选档；
 * - `time_bands{timezone, bands[{band_id, display_name, windows[{start, end}], multiplier | 价格…}]}`：
 *   左闭右开，end < start 跨零点；同一段里折扣和价格二选一；分档模型只能用折扣。
 */
import type { MePricing } from "./meCoreTypes";
import {
  ME_PRICE_FIELD,
  ME_PRICING_MODE_PER_TOKEN,
  isPriceInput,
  tokensLabel,
} from "./meModelAttrs";
import {
  isEndTime,
  isStartTime,
  windowsFromWire,
  windowsOverlap,
  windowsToWire,
  type MeWindowForm,
} from "./meTimeWindows";

export type { MeWindowForm } from "./meTimeWindows";

export interface MePriceCells {
  input: string;
  output: string;
  cacheRead: string;
  cacheCreation: string;
  cacheCreation1h: string;
}

/** 一档：`max` 是上限（可写 32K、1M），空串表示「以上」，只许最后一档空着。 */
export interface MeTierForm extends MePriceCells {
  max: string;
}

export const ME_OFF_PEAK_MODE = { DISCOUNT: "discount", PRICE: "price" } as const;
export type MeOffPeakMode = (typeof ME_OFF_PEAK_MODE)[keyof typeof ME_OFF_PEAK_MODE];

export const ME_DAYS = { WEEKDAYS: [1, 2, 3, 4, 5], WEEKEND: [6, 7] } as const;

export interface MeOffPeakForm extends MePriceCells {
  timezone: string;
  windows: MeWindowForm[];
  mode: MeOffPeakMode;
  /** 倍率，十进制字符串，0.5 = 五折。 */
  multiplier: string;
}

export interface MePricingForm {
  currency: string;
  tiers: MeTierForm[];
  offPeak: MeOffPeakForm | null;
}

export const ME_DEFAULT_TIMEZONE = "Asia/Shanghai";
const OFF_PEAK_BAND_ID = "off_peak";
const TIER_MAX_LIMIT = 100_000_000;
const MULTIPLIER_MAX = 10;

const CELL_FIELDS: [keyof MePriceCells, string][] = [
  ["input", ME_PRICE_FIELD.INPUT],
  ["output", ME_PRICE_FIELD.OUTPUT],
  ["cacheRead", ME_PRICE_FIELD.CACHE_READ],
  ["cacheCreation", ME_PRICE_FIELD.CACHE_CREATION],
  ["cacheCreation1h", ME_PRICE_FIELD.CACHE_CREATION_1H],
];

export const emptyCells = (): MePriceCells => ({
  input: "",
  output: "",
  cacheRead: "",
  cacheCreation: "",
  cacheCreation1h: "",
});

/** 表单里已经填了 1 小时写入价（连接不允许 1h 时也要显示这一列，免得存过的值看不到）。 */
export const hasCache1hPrice = (form: MePricingForm): boolean =>
  form.tiers.some((tier) => tier.cacheCreation1h.trim() !== "") ||
  Boolean(form.offPeak?.cacheCreation1h.trim());
export const emptyTier = (): MeTierForm => ({ max: "", ...emptyCells() });
export const emptyWindow = (): MeWindowForm => ({ start: "", end: "", days: null });
export const newOffPeak = (): MeOffPeakForm => ({
  timezone: ME_DEFAULT_TIMEZONE,
  windows: [emptyWindow()],
  mode: ME_OFF_PEAK_MODE.DISCOUNT,
  multiplier: "",
  ...emptyCells(),
});

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";

function cellsOf(source: Record<string, unknown>): MePriceCells {
  const cells = emptyCells();
  for (const [key, field] of CELL_FIELDS) cells[key] = text(source[field]);
  return cells;
}

function cellsToFields(cells: MePriceCells): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, field] of CELL_FIELDS) if (cells[key].trim()) out[field] = cells[key].trim();
  return out;
}

/** 上限写法：32000、32K、1M；读回时能原样还原的用 K/M，不能的写原数。 */
export function parseTierMax(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kKmM]?)\s*$/.exec(value.replace(/,/g, ""));
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const n = Math.round(Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1));
  return n >= 1 && n <= TIER_MAX_LIMIT ? n : null;
}

function tierMaxText(value: unknown): string {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) return "";
  const label = tokensLabel(value);
  return parseTierMax(label) === value ? label : String(value);
}

/** 已存的 pricing → 表单；没有价格时一档空表、币种用默认值。 */
export function pricingFormOf(
  pricing: MePricing | null | undefined,
  defaultCurrency: string,
): MePricingForm {
  const empty: MePricingForm = { currency: defaultCurrency, tiers: [emptyTier()], offPeak: null };
  if (!pricing || (pricing.pricing_mode && pricing.pricing_mode !== ME_PRICING_MODE_PER_TOKEN)) {
    return empty;
  }
  const bands = (record(pricing.context_gradient)?.bands as unknown[] | undefined) ?? [];
  const tiers = bands
    .map(record)
    .filter((band): band is Record<string, unknown> => band !== null)
    .map((band) => ({ max: tierMaxText(band.max_context_tokens), ...cellsOf(band) }));
  const timeBands = record(pricing.time_bands);
  const band = record((timeBands?.bands as unknown[] | undefined)?.[0]);
  const windows = windowsFromWire(
    ((band?.windows as unknown[] | undefined) ?? [])
      .map(record)
      .filter((item): item is Record<string, unknown> => item !== null)
      .map((item) => ({
        start: text(item.start),
        end: text(item.end),
        days: daysOf(item.weekdays),
      })),
  );
  const multiplier = text(band?.multiplier);
  return {
    currency: typeof pricing.currency === "string" ? pricing.currency : defaultCurrency,
    tiers: tiers.length > 1 ? tiers : [{ max: "", ...cellsOf(pricing) }],
    offPeak: band
      ? {
          timezone: text(timeBands?.timezone) || ME_DEFAULT_TIMEZONE,
          windows: windows.length ? windows : [emptyWindow()],
          mode: multiplier ? ME_OFF_PEAK_MODE.DISCOUNT : ME_OFF_PEAK_MODE.PRICE,
          multiplier,
          ...cellsOf(band),
        }
      : null,
  };
}

/** 表单 → 整份 pricing（PATCH 整份替换）。先 `validatePricingForm` 通过再调。 */
export function pricingOfForm(form: MePricingForm): MePricing {
  const pricing: MePricing = {
    pricing_mode: ME_PRICING_MODE_PER_TOKEN,
    currency: form.currency,
    ...cellsToFields(form.tiers[0]),
  };
  if (form.tiers.length > 1) {
    let previous: number | null = null;
    pricing.context_gradient = {
      bands: form.tiers.map((tier, index) => {
        const max = parseTierMax(tier.max);
        const name = max !== null ? `≤${tokensLabel(max)}` : `>${tokensLabel(previous ?? 0)}`;
        previous = max;
        return {
          band_id: `tier_${index + 1}`,
          display_name: name,
          max_context_tokens: max,
          ...cellsToFields(tier),
        };
      }),
    };
  }
  const off = form.offPeak;
  if (off) {
    const prices =
      off.mode === ME_OFF_PEAK_MODE.DISCOUNT
        ? { multiplier: off.multiplier.trim() }
        : cellsToFields(off);
    pricing.time_bands = {
      timezone: off.timezone,
      bands: [
        {
          band_id: OFF_PEAK_BAND_ID,
          display_name: "off-peak",
          windows: windowsToWire(off.windows),
          ...prices,
        },
      ],
    };
  }
  return pricing;
}

/** 校验不过的原因：`code` 对应 i18n `meCore.price.error.<code>`，`tier` 是第几档（从 1 数）。 */
export interface MePricingError {
  code: string;
  tier?: number;
}

const filledCellsValid = (cells: MePriceCells) =>
  CELL_FIELDS.every(([key]) => !cells[key].trim() || isPriceInput(cells[key]));

/** 和 MH 的规则一致，前端先挡住，不等 422。返回第一条问题；没问题返回 null。 */
export function validatePricingForm(form: MePricingForm): MePricingError | null {
  const tiered = form.tiers.length > 1;
  let previous = 0;
  for (const [index, tier] of form.tiers.entries()) {
    const at = tiered ? { tier: index + 1 } : {};
    if (!tier.input.trim() || !tier.output.trim()) return { code: "priceRequired", ...at };
    if (!filledCellsValid(tier)) return { code: "priceInvalid", ...at };
    if (!tiered) continue;
    const last = index === form.tiers.length - 1;
    if (!tier.max.trim()) {
      if (!last) return { code: "tierMaxRequired", ...at };
      continue;
    }
    const max = parseTierMax(tier.max);
    if (max === null) return { code: "tierMaxInvalid", ...at };
    if (max <= previous) return { code: "tierMaxOrder", ...at };
    previous = max;
  }
  const off = form.offPeak;
  if (!off) return null;
  for (const w of off.windows) {
    if (!w.start || !w.end) return { code: "timeRequired" };
    if (!isStartTime(w.start) || !isEndTime(w.end)) return { code: "timeInvalid" };
    if (w.start === w.end) return { code: "timeSame" };
  }
  if (windowsOverlap(off.windows)) return { code: "timeOverlap" };
  if (off.mode === ME_OFF_PEAK_MODE.DISCOUNT) {
    const m = Number(off.multiplier);
    if (!isPriceInput(off.multiplier) || !(m > 0) || m > MULTIPLIER_MAX) {
      return { code: "multiplierInvalid" };
    }
    return null;
  }
  if (tiered) return { code: "offPeakTieredPrice" };
  if (!CELL_FIELDS.some(([key]) => off[key].trim())) return { code: "offPeakPriceRequired" };
  return filledCellsValid(off) ? null : { code: "priceInvalid" };
}

function daysOf(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const days = [
    ...new Set(value.filter((d): d is number => Number.isInteger(d) && d >= 1 && d <= 7)),
  ];
  return days.length && days.length < 7 ? days.sort((a, b) => a - b) : null;
}

/** 模型行的价格摘要用：有没有分档、谷时是折扣（倍率）还是另给价。 */
export function pricingExtrasOf(pricing: MePricing | null | undefined): {
  tiered: boolean;
  offPeakMultiplier: string | null;
  offPeakPrice: boolean;
} {
  const form = pricingFormOf(pricing, "");
  const off = form.offPeak;
  return {
    tiered: form.tiers.length > 1,
    offPeakMultiplier: off?.mode === ME_OFF_PEAK_MODE.DISCOUNT ? off.multiplier || null : null,
    offPeakPrice: off?.mode === ME_OFF_PEAK_MODE.PRICE,
  };
}

/**
 * 倍率 → 界面上的折扣数，刻度由语言包 `meCore.price.discountScale` 给（P-026）：
 * 中文 10 → 「几折」（0.5 → 5，0.75 → 7.5）；英文 100 → 百分比（0.5 → 50）。保留一位小数。
 * 不小于 1 的返回 null（界面写 ×1.5）；刻度读不出来时按 100。
 */
export function discountValue(multiplier: string, scale: number): string | null {
  const m = Number(multiplier);
  if (!(m > 0 && m < 1)) return null;
  const s = Number.isFinite(scale) && scale > 0 ? scale : 100;
  return String(Math.round(m * s * 10) / 10);
}
