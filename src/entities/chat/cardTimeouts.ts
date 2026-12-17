/**
 * 确认 / 询问卡片的限时类别，与 sidecar `card_timeouts.CARD_TIMEOUT_CATEGORIES`
 * 同序同值。设置页穿梭框按此顺序展示，卡片底部的"此类不限时"开关按卡片所属类别切换。
 */
export const CARD_TIMEOUT_CATEGORIES = [
  "file_edit",
  "shell",
  "skill_script",
  "install",
  "memory",
  "rule_proposal",
  "browser",
  "ask_user",
  "other",
] as const;

export type CardTimeoutCategory = (typeof CARD_TIMEOUT_CATEGORIES)[number];

/**
 * 归入 `install` 类别的放行记账键，与 sidecar `tool_confirm._INSTALL_SESSION_KEYS` 对齐。
 * 旧版 sidecar 或历史卡片不带类别时，确认卡按它推断限时类别。
 */
export const INSTALL_SESSION_KEYS: ReadonlySet<string> = new Set([
  "skill_install",
  "plugin_worker",
  "plugin_pack",
  "plugin_workspace",
  "mcp_install",
  "cli_install",
]);

export function isCardTimeoutCategory(value: unknown): value is CardTimeoutCategory {
  return (CARD_TIMEOUT_CATEGORIES as readonly string[]).includes(value as string);
}

/** 只保留认识的类别，按固定顺序去重。 */
export function normalizeUntimedCategories(values: readonly unknown[]): CardTimeoutCategory[] {
  const wanted = new Set(values);
  return CARD_TIMEOUT_CATEGORIES.filter((category) => wanted.has(category));
}
