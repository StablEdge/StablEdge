import type { MeUsageAmount } from "./meUsageApi";
import type { MeUsageDay } from "./meUsageDays";

/** 一次都没有定价记录时的币种：中文界面写人民币，其他语言写美元（维护者 12-13 定）。 */
export function fallbackUsageCurrency(locale: string): string {
  return locale.startsWith("zh") ? "CNY" : "USD";
}

/** 金额照原币种显示；不足 1 分的小额多留两位，免得写成 0.00；0 不带小数。 */
export function formatUsageAmount(amount: string, currency: string, locale: string): string {
  const value = Number(amount);
  const tiny = value !== 0 && Math.abs(value) < 0.01;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: value === 0 ? 0 : 2,
      maximumFractionDigits: value === 0 ? 0 : tiny ? 4 : 2,
    }).format(value);
  } catch {
    return `${amount} ${currency}`;
  }
}

const TOKEN_UNITS: readonly [number, string][] = [
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "K"],
];

/** tokens 缩写：不到 1000 写原数，往上写 540.6K、182.4M（单位字母各语言通用，稿子定的写法）。 */
export function formatUsageTokens(value: number, locale: string): string {
  for (const [size, unit] of TOKEN_UNITS) {
    if (Math.abs(value) >= size) {
      const scaled = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
        value / size,
      );
      return `${scaled}${unit}`;
    }
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

/** 命中率：整数百分比；大于 0 但不到 1% 时写「<1%」，免得看着像没命中。 */
export function formatUsageHitRate(rate: number, locale: string): string {
  const format = (value: number) =>
    new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(value);
  return rate > 0 && rate < 0.01 ? `<${format(0.01)}` : format(rate);
}

/** 「12月10日」/「Dec 10」：用量表切换里点选某一天的标签。 */
export function usageShortDateText(date: Date, locale: string): string {
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** 「2026年12月14日 周一」/「December 14, 2026 Mon」：年月日写全，空一格再写星期。 */
export function usageDateText(date: Date, locale: string): string {
  const day = date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
  return `${day} ${date.toLocaleDateString(locale, { weekday: "short" })}`;
}

/**
 * 一天的金额，按币种分开写；没有定价金额时按零调用币种写 0。
 * 传了 `unpricedLabel` 且当天有未定价的调用时，最前面加一段「未定价」（全部未定价时只写它，不写 0；
 * 放前面是因为窄侧栏里金额会被省略，先保住这个信号），
 * 免得没填单价的模型把金额显示得像是只花了几分钱。
 */
export function usageAmountParts(
  day: Pick<MeUsageDay, "amounts"> & { unpriced?: number },
  fallbackCurrency: string,
  locale: string,
  unpricedLabel?: string,
): string[] {
  const unpriced = Boolean(unpricedLabel) && (day.unpriced ?? 0) > 0;
  if (day.amounts.length === 0)
    return unpriced
      ? [unpricedLabel as string]
      : [formatUsageAmount("0", fallbackCurrency, locale)];
  const parts = day.amounts.map((item: MeUsageAmount) =>
    formatUsageAmount(item.amount, item.currency, locale),
  );
  return unpriced ? [unpricedLabel as string, ...parts] : parts;
}

/**
 * 收起的用量框一行放不下「未定价」（维护者 12-16 代定）：有未定价调用时只写已计价金额，末尾加「+」；
 * 全部未定价时不写金额。悬停提示和展开卡照旧用 `usageAmountParts` 写全。
 */
export function usageAmountPartsCompact(
  day: Pick<MeUsageDay, "amounts"> & { unpriced?: number },
  fallbackCurrency: string,
  locale: string,
): string[] {
  if ((day.unpriced ?? 0) === 0) return usageAmountParts(day, fallbackCurrency, locale);
  const parts = usageAmountParts(day, fallbackCurrency, locale, "");
  if (day.amounts.length === 0) return [];
  return parts.map((part, index) => (index === parts.length - 1 ? `${part}+` : part));
}
