/**
 * 后台推来的数据（sidecar SSE、宿主事件、旧版落盘的 metadata）字段类型不可信时的取值工具
 * （前端空值审查 B1、B2）。取代 `(x as string) || ""`：值是对象或数组时那种写法拦不住，
 * 下游 `.startsWith` / React 渲染会直接抛错。
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 显示用文本：字符串原样返回；null / undefined 返回 ""；数字、布尔转字符串；
 * 对象、数组按 JSON 序列化（工具结构化结果也能看到内容），序列化失败退回 `String()`。
 */
export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/** 标识类字段（id、工具名、模型键）：只认字符串和有限数字，其他一律当缺失。 */
export function asId(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/** 字符串数组：不是数组返回空数组，元素逐个转成显示文本并丢掉空项。 */
export function asTextList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asText).filter((item) => item.length > 0);
}
