import type { MeUsageAmount, MeUsageGroup } from "./meUsageApi";

/**
 * 一组用量的各个维度（Q-555，用户 12-15 定）。一天、一天里的一个模型、近一年的一个模型都用这一套。
 * - `calls` 只算成功的，失败的另记在 `errors`。
 * - `input` = total − output：上游实际读过的全部输入，含缓存读和缓存写（Messages 系的 input 不含缓存）。
 * - `output` 含思考 token，思考不单独成列。
 * - 命中率 = `cacheRead` ÷ `cacheBasis`；`cacheReportedCalls` 为 0 时不算（显示「—」）。
 */
export interface MeUsageMetrics {
  calls: number;
  errors: number;
  tokens: number;
  input: number;
  output: number;
  /**
   * 命中率的分子：MH `cache_read_reported_tokens`（只算报了缓存字段的调用，和分母同一个条件）。
   * 老 wheel 没有这个字段时退回 `cache_read_input_tokens`。
   */
  cacheRead: number;
  /** MH `cache_basis_tokens`：只算报了缓存字段的那些调用的 total − output。 */
  cacheBasis: number;
  cacheReportedCalls: number;
  unpriced: number;
  /** 按币种的金额，不含 0；十进制字符串，不按浮点累加。 */
  amounts: MeUsageAmount[];
}

export const EMPTY_USAGE_METRICS: MeUsageMetrics = {
  calls: 0,
  errors: 0,
  tokens: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheBasis: 0,
  cacheReportedCalls: 0,
  unpriced: 0,
  amounts: [],
};

const num = (value: number | undefined | null) => (typeof value === "number" ? value : 0);

/** MH 一组 → 各维度。旧 wheel 没有 `total_tokens` 时按输入 + 输出估，没有缓存字段时命中率不算。 */
export function usageMetricsOf(group: MeUsageGroup): MeUsageMetrics {
  const output = num(group.output_tokens);
  const tokens =
    typeof group.total_tokens === "number" ? group.total_tokens : num(group.input_tokens) + output;
  return {
    calls: Math.max(0, group.calls - group.errors),
    errors: group.errors,
    tokens,
    input: Math.max(0, tokens - output),
    output,
    cacheRead:
      typeof group.cache_read_reported_tokens === "number"
        ? group.cache_read_reported_tokens
        : num(group.cache_read_input_tokens),
    cacheBasis: num(group.cache_basis_tokens),
    cacheReportedCalls: num(group.cache_reported_calls),
    unpriced: group.unpriced_calls,
    amounts: (group.amounts ?? []).filter((item) => Number(item.amount) !== 0),
  };
}

/** 两个十进制金额字符串相加（按最长小数位放大成整数再加，不丢精度）。 */
export function addDecimalStrings(a: string, b: string): string {
  const parse = (text: string) => {
    const negative = text.trim().startsWith("-");
    const [whole = "0", frac = ""] = text.trim().replace(/^[-+]/, "").split(".");
    return { negative, whole: whole || "0", frac };
  };
  const left = parse(a);
  const right = parse(b);
  const scale = Math.max(left.frac.length, right.frac.length);
  const toBig = (part: ReturnType<typeof parse>) => {
    const value = BigInt(part.whole + part.frac.padEnd(scale, "0"));
    return part.negative ? -value : value;
  };
  const sum = toBig(left) + toBig(right);
  const negative = sum < 0n;
  const digits = (negative ? -sum : sum).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const frac = scale > 0 ? digits.slice(digits.length - scale).replace(/0+$/, "") : "";
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

function mergeAmounts(into: MeUsageAmount[], add: readonly MeUsageAmount[]): MeUsageAmount[] {
  const merged = into.map((item) => ({ ...item }));
  for (const item of add) {
    const found = merged.find((entry) => entry.currency === item.currency);
    if (found) found.amount = addDecimalStrings(found.amount, item.amount);
    else merged.push({ ...item });
  }
  return merged.filter((item) => Number(item.amount) !== 0);
}

/** 几组相加（近一年的合计、同一模型跨天累计）。 */
export function sumUsageMetrics(list: readonly MeUsageMetrics[]): MeUsageMetrics {
  return list.reduce<MeUsageMetrics>(
    (total, item) => ({
      calls: total.calls + item.calls,
      errors: total.errors + item.errors,
      tokens: total.tokens + item.tokens,
      input: total.input + item.input,
      output: total.output + item.output,
      cacheRead: total.cacheRead + item.cacheRead,
      cacheBasis: total.cacheBasis + item.cacheBasis,
      cacheReportedCalls: total.cacheReportedCalls + item.cacheReportedCalls,
      unpriced: total.unpriced + item.unpriced,
      amounts: mergeAmounts(total.amounts, item.amounts),
    }),
    EMPTY_USAGE_METRICS,
  );
}

const negate = (amount: string) =>
  amount.trim().startsWith("-") ? amount.trim().slice(1) : `-${amount.trim()}`;

const COUNT_FIELDS = [
  "calls",
  "errors",
  "tokens",
  "input",
  "output",
  "cacheRead",
  "cacheBasis",
  "cacheReportedCalls",
  "unpriced",
] as const;

/**
 * `part` 是不是 `whole` 的一部分：每个计数都不超过，每种币种的金额也不超过（`whole` 没有的币种算超过）。
 * 两次查询时点不同（中间又来了调用）时可能对不上，这时不拆，免得减出负数或总数变了。
 */
export function usageMetricsWithin(part: MeUsageMetrics, whole: MeUsageMetrics): boolean {
  if (COUNT_FIELDS.some((field) => part[field] > whole[field])) return false;
  return part.amounts.every((item) => {
    const total = whole.amounts.find((entry) => entry.currency === item.currency);
    return (
      total !== undefined && !addDecimalStrings(total.amount, negate(item.amount)).startsWith("-")
    );
  });
}

/** `whole` 里扣掉其中一部分 `part`（先用 {@link usageMetricsWithin} 确认放得下）。 */
export function subtractUsageMetrics(whole: MeUsageMetrics, part: MeUsageMetrics): MeUsageMetrics {
  const minus = (a: number, b: number) => Math.max(0, a - b);
  return {
    calls: minus(whole.calls, part.calls),
    errors: minus(whole.errors, part.errors),
    tokens: minus(whole.tokens, part.tokens),
    input: minus(whole.input, part.input),
    output: minus(whole.output, part.output),
    cacheRead: minus(whole.cacheRead, part.cacheRead),
    cacheBasis: minus(whole.cacheBasis, part.cacheBasis),
    cacheReportedCalls: minus(whole.cacheReportedCalls, part.cacheReportedCalls),
    unpriced: minus(whole.unpriced, part.unpriced),
    amounts: mergeAmounts(
      whole.amounts,
      part.amounts.map((item) => ({ ...item, amount: negate(item.amount) })),
    ),
  };
}

/** 缓存命中率 0～1；没有一次调用报过缓存字段时返回 null（显示「—」，不显示 0%）。 */
export function usageHitRate(metrics: MeUsageMetrics): number | null {
  if (metrics.cacheReportedCalls <= 0 || metrics.cacheBasis <= 0) return null;
  return Math.min(1, metrics.cacheRead / metrics.cacheBasis);
}

/** 排序用的金额（几种币种的数值直接相加，只用来排先后）。 */
export function usageAmountRank(metrics: MeUsageMetrics): number {
  return metrics.amounts.reduce((sum, item) => sum + Number(item.amount), 0);
}

/** 有没有任何调用（含失败）。 */
export function hasUsageCalls(metrics: MeUsageMetrics): boolean {
  return metrics.calls + metrics.errors > 0;
}
