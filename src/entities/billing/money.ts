/**
 * 金额一律用「分」（整数）在前端流转，避免浮点误差；服务端收发的是十进制字符串（如 `"62.30"`）。
 */

/** 1 元 = 100 分。 */
export const CENTS_PER_YUAN = 100;
/** 服务端金额字符串最多两位小数。 */
const FRACTION_DIGITS = 2;
/** 服务端金额字符串的形状（允许负数：欠费余额）。 */
const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;
/** 科学计数法（Python Decimal 把 0 写成 `"0E-8"`）：按数值解析。 */
const EXPONENT_PATTERN = /^-?\d+(?:\.\d+)?[eE][-+]?\d+$/;
/** 用户输入的金额：非负、最多两位小数。 */
const INPUT_PATTERN = /^\d+(?:\.\d{1,2})?$/;

/**
 * 服务端金额（字符串或数字）→ 分；认不出返回 `null`。超过两位的小数按四舍五入收到分。
 * 不足半分的欠款（DAB 的 `"-0.00032400"`）收成 0 而不是 -0：`Intl` 会把 -0 写成「-¥0.00」。
 */
export function parseCents(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.round(value * CENTS_PER_YUAN) || 0 : null;
  }
  if (typeof value !== "string") return null;
  if (EXPONENT_PATTERN.test(value.trim())) return parseCents(Number(value.trim()));
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  const padded = `${fraction}000`.slice(0, FRACTION_DIGITS + 1);
  const cents =
    Number(whole) * CENTS_PER_YUAN +
    Number(padded.slice(0, FRACTION_DIGITS)) +
    (Number(padded[FRACTION_DIGITS]) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(cents)) return null;
  return sign && cents !== 0 ? -cents : cents;
}

/** 分 → 服务端要的十进制字符串（`5000` → `"50.00"`）。 */
export function centsToDecimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / CENTS_PER_YUAN);
  const fraction = String(abs % CENTS_PER_YUAN).padStart(FRACTION_DIGITS, "0");
  return `${sign}${whole}.${fraction}`;
}

export type AmountInputResult =
  | { kind: "empty" }
  | { kind: "format" }
  | { kind: "ok"; cents: number };

/** 用户在自定义金额框里敲的字 → 分。只认非负、最多两位小数。 */
export function parseAmountInput(raw: string): AmountInputResult {
  const text = raw.trim();
  if (!text) return { kind: "empty" };
  if (!INPUT_PATTERN.test(text)) return { kind: "format" };
  const cents = parseCents(text);
  return cents === null ? { kind: "format" } : { kind: "ok", cents };
}

/**
 * 按当前语言和币种显示金额，如 zh-CN + CNY → `¥50.00`。币种码不合法时退回「数字 + 币种码」。
 * `compact` 为 true 且是整元时不带小数（档位按钮上的 `¥50`）。
 */
export function formatMoney(
  cents: number,
  currency: string,
  locale: string,
  compact = false,
): string {
  const amount = cents / CENTS_PER_YUAN;
  const digits = compact && cents % CENTS_PER_YUAN === 0 ? 0 : FRACTION_DIGITS;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${centsToDecimal(cents)} ${currency}`;
  }
}

/** 币种符号（CNY → `¥`），放在金额输入框前面；取不到时用币种码。 */
export function currencySymbol(currency: string, locale: string): string {
  try {
    const part = new Intl.NumberFormat(locale, { style: "currency", currency })
      .formatToParts(0)
      .find((item) => item.type === "currency");
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}
