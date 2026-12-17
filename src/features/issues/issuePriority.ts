/** 优先级的展示映射：存储值 0~3 不变，文案为 无 / 低 / 中 / 高。 */
import { PRIORITY_GLYPH } from "./constants";

/** 宿主接受的全部优先级存储值（与 `issue_policy_get.priorities` 一致）。 */
export const ISSUE_PRIORITY_VALUES = [0, 1, 2, 3] as const;

/** 优先级文案的 i18n key（`pages` namespace）。 */
export function priorityLabelKey(priority: number): string {
  return `issues.priority.${priority}`;
}

/** 是否最高档：最高档文字与信号条用暖红色。 */
export function isHighPriority(priority: number): boolean {
  const glyph = PRIORITY_GLYPH[priority];
  return glyph?.kind === "bars" && glyph.high;
}
