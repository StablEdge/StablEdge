/** 工具结果 JSON 的宽松读取：结果是给模型的文本，只有整段是 JSON 对象 / 数组时才当结构化结果。 */

const JSON_OPENERS: readonly string[] = ["{", "["];

export function parseJsonOutput(output: string | undefined): unknown {
  const text = output?.trim() ?? "";
  if (!JSON_OPENERS.some((opener) => text.startsWith(opener))) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
