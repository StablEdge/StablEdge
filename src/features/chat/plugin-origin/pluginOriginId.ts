/** 用户段 metadata 的 `pluginOrigin` 原值 → 发起插件的 id；形状不对（旧数据、被改写）时返回 null。 */
export function pluginOriginIdOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const pluginId: unknown = (value as Record<string, unknown>).pluginId;
  return typeof pluginId === "string" && pluginId.length > 0 ? pluginId : null;
}

/** 用户段 metadata 的 `starterOrigin` 原值 → 发送时记下的插件名；没有或形状不对时返回 null。 */
export function starterOriginNameOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name: unknown = (value as Record<string, unknown>).pluginName;
  return typeof name === "string" && name.length > 0 ? name : null;
}
