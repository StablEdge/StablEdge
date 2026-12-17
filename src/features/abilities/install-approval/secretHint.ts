/**
 * 安装审批卡的「疑似明文密钥」检测（Q282）：纯函数，只给卡片标红提示，不拦截、不改审批结果。
 * 规则见 `secretHintConstants.ts`；变量引用和空值一律不报。
 */
import {
  BASE64_MIN_ENTROPY,
  BASE64_PATTERN,
  BEARER_PATTERN,
  FLAG_PATTERN,
  HEX_PATTERN,
  HIGH_ENTROPY_MIN_LENGTH,
  KEY_VALUE_MIN_LENGTH,
  KEY_VALUE_PATTERN,
  SECRET_KEY_PATTERN,
  SECRET_PREFIX_PATTERNS,
  SECRET_REASON_BEARER,
  SECRET_REASON_ENTROPY,
  SECRET_REASON_FLAG_VALUE,
  SECRET_REASON_KEY_VALUE,
  SECRET_REASON_PREFIX,
  VARIABLE_REF_PATTERN,
  type SecretReason,
} from "./secretHintConstants";

export interface SecretHit {
  /** 命中项在输入列表里的下标（`--token xxx` 形态指向值那一项）。 */
  index: number;
  reason: SecretReason;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/s.exec(trimmed);
  return quoted ? quoted[2].trim() : trimmed;
}

function isPlainValue(value: string): boolean {
  return value !== "" && !VARIABLE_REF_PATTERN.test(value);
}

function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isHighEntropy(value: string): boolean {
  if (value.length < HIGH_ENTROPY_MIN_LENGTH) return false;
  if (HEX_PATTERN.test(value)) return /\d/.test(value) && /[a-f]/i.test(value);
  if (!BASE64_PATTERN.test(value)) return false;
  const mixed = /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value);
  return mixed && shannonEntropy(value) >= BASE64_MIN_ENTROPY;
}

/** 只看值本身的形态：厂商前缀、Bearer、高熵串。 */
export function valueShapeReason(raw: string): SecretReason | null {
  const value = stripQuotes(raw);
  if (!isPlainValue(value)) return null;
  if (BEARER_PATTERN.test(value)) return SECRET_REASON_BEARER;
  if (SECRET_PREFIX_PATTERNS.some((pattern) => pattern.test(value))) return SECRET_REASON_PREFIX;
  if (isHighEntropy(value)) return SECRET_REASON_ENTROPY;
  return null;
}

function keyValueReason(entry: string): SecretReason | null {
  const match = KEY_VALUE_PATTERN.exec(entry.trim());
  if (!match) return null;
  const value = stripQuotes(match[2]);
  if (!isPlainValue(value)) return null;
  const shape = valueShapeReason(value);
  if (shape) return shape;
  if (SECRET_KEY_PATTERN.test(match[1]) && value.length >= KEY_VALUE_MIN_LENGTH) {
    return SECRET_REASON_KEY_VALUE;
  }
  return null;
}

function isSecretFlag(entry: string): boolean {
  const match = FLAG_PATTERN.exec(entry.trim());
  return match !== null && SECRET_KEY_PATTERN.test(match[1]);
}

function flagValueReason(value: string): SecretReason | null {
  const plain = stripQuotes(value);
  if (!isPlainValue(plain) || plain.startsWith("-")) return null;
  return (
    valueShapeReason(plain) ??
    (plain.length >= KEY_VALUE_MIN_LENGTH ? SECRET_REASON_FLAG_VALUE : null)
  );
}

/**
 * 逐项检查参数列表（命令参数、`KEY=VALUE` 形式的环境变量等），返回疑似明文密钥的命中项。
 * 每个下标最多报一次。
 */
export function detectSecretLike(entries: readonly string[]): SecretHit[] {
  const hits = new Map<number, SecretReason>();
  entries.forEach((entry, index) => {
    if (hits.has(index)) return;
    const next = entries[index + 1];
    if (next !== undefined && isSecretFlag(entry)) {
      const reason = flagValueReason(next);
      if (reason) hits.set(index + 1, reason);
      return;
    }
    const reason = keyValueReason(entry) ?? valueShapeReason(entry);
    if (reason) hits.set(index, reason);
  });
  return [...hits.entries()].map(([index, reason]) => ({ index, reason }));
}
