import type { QuotaSnapshot } from "./desktopEntitlement";

function normalizeMinus(value: string): string {
  return value.trim().replace(/^\u2212/, "-");
}

function isAllZeros(digits: string): boolean {
  return digits.length === 0 || /^0+$/.test(digits);
}

/** remaining < 0 且并非 -0；用于赤字样式，不参与金额计算。 */
export function isNegativeQuotaAmount(value: string | number): boolean {
  if (typeof value === "number") return value < 0;
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(normalizeMinus(value));
  if (!match || match[1] !== "-") return false;
  return !isAllZeros(match[2]) || !isAllZeros(match[3] ?? "");
}

/**
 * 仅格式化展示，保留领域层八位小数字符串。
 * 直接截取两位、不经过浮点数；负值保留符号，例如 `"-0.08007740"` → `-0.08`。
 */
export function formatQuotaAmount(value: string | number): string {
  if (typeof value === "number") return String(value);
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(normalizeMinus(value));
  if (!match) return value;
  const sign = match[1] === "-" ? "-" : "";
  const decimals = (match[3] ?? "").padEnd(2, "0").slice(0, 2);
  return `${sign}${match[2]}.${decimals}`;
}

const MONEY_SCALE = 8;

function parseScaledMoney(value: string): bigint | null {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(normalizeMinus(value));
  if (!match) return null;
  const sign = match[1] === "-" ? -1n : 1n;
  const frac = (match[3] ?? "").padEnd(MONEY_SCALE, "0").slice(0, MONEY_SCALE);
  return sign * BigInt(`${match[2]}${frac}`);
}

/**
 * 消耗金额占当月额度的百分比。用八位定点数整除，不经过 float。
 * `budget` 为 100%；金额或额度无效时返回 null。
 */
export function quotaAmountPercent(amount: string, budget: string): number | null {
  return quotaAmountsPercent([amount], budget);
}

const ZERO_AMOUNT = "0.00000000";
const MIN_BAR_SHARE_PERCENT = 1;

/**
 * 进度条色块宽度。整除后不足 1% 但金额仍大于 0 时给最小 1%，避免近 0 段被吃掉。
 */
export function quotaBarSharePercent(amount: string, scale: string): number {
  const percent = quotaAmountPercent(amount, scale);
  if (percent === null) return 0;
  if (percent > 0) return Math.min(100, percent);
  return isQuotaAmountGreater(amount, ZERO_AMOUNT) ? MIN_BAR_SHARE_PERCENT : 0;
}

/** 多笔金额合计后再对 `budget` 取整百分比，避免逐项取整再相加。 */
export function quotaAmountsPercent(amounts: string[], budget: string): number | null {
  const scaledBudget = parseScaledMoney(budget);
  if (scaledBudget === null || scaledBudget <= 0n) return null;
  const scaledAmount = sumScaled(amounts);
  if (scaledAmount === null) return null;
  return Number((scaledAmount * 100n) / scaledBudget);
}

function sumScaled(amounts: string[]): bigint | null {
  let total = 0n;
  for (const amount of amounts) {
    const scaled = parseScaledMoney(amount);
    if (scaled === null || scaled < 0n) return null;
    total += scaled;
  }
  return total;
}

function formatScaled(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const whole = abs / 10n ** BigInt(MONEY_SCALE);
  const frac = (abs % 10n ** BigInt(MONEY_SCALE)).toString().padStart(MONEY_SCALE, "0");
  return `${sign}${whole}.${frac}`;
}

/** 合计多笔八位小数字符串；无效时返回 null。 */
export function sumQuotaAmounts(amounts: string[]): string | null {
  const total = sumScaled(amounts);
  if (total === null) return null;
  return formatScaled(total);
}

/** 两笔金额的较大者，用作进度条缩放分母。 */
export function maxQuotaAmount(left: string, right: string): string | null {
  const scaledLeft = parseScaledMoney(left);
  const scaledRight = parseScaledMoney(right);
  if (scaledLeft === null || scaledRight === null) return null;
  return scaledLeft >= scaledRight ? left : right;
}

export function isQuotaAmountGreater(left: string, right: string): boolean {
  const scaledLeft = parseScaledMoney(left);
  const scaledRight = parseScaledMoney(right);
  if (scaledLeft === null || scaledRight === null) return false;
  return scaledLeft > scaledRight;
}

export function formatQuotaDisplay(
  quota: QuotaSnapshot,
  labels: { unlimited: string; unit: string },
): string {
  if (quota.unlimited) return labels.unlimited;
  return `${formatQuotaAmount(quota.remaining)} / ${formatQuotaAmount(quota.budget)} ${labels.unit}`.trim();
}
