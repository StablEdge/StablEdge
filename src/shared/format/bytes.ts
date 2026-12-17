const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/**
 * 字节数转人类可读体积（二进制进位）。
 *
 * 0 与负数单独处理避免 `log(0)` 得到 `-Infinity`；字节档不带小数（`512 B` 比
 * `512.0 B` 自然），其余档保留一位。`null` / `undefined` 返回 `fallback`，供
 * 「体积未知」的场景直接透传占位符。
 */
export function formatBytes(bytes: number | null | undefined, fallback = "0 B"): string {
  if (bytes === null || bytes === undefined) return fallback;
  if (bytes <= 0) return "0 B";
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), UNITS.length - 1);
  const value = bytes / 1024 ** exp;
  return `${value.toFixed(exp === 0 ? 0 : 1)} ${UNITS[exp]}`;
}
