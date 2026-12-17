/**
 * 对话级文件访问范围的具名常量（docs/events.md §2.61）。取值由宿主枚举经 codegen 给出类型，
 * 这里只做具名常量，`satisfies` 保证与生成类型一致。与用户配置的 `accessScope` 是同一套词。
 */
import type { ThreadAccessScopeValue } from "../../generated/commands";

/** 受限模式 / 全局模式。 */
export const ACCESS_SCOPE = {
  RESTRICTED: "restricted",
  FULL: "full",
} as const satisfies Record<string, ThreadAccessScopeValue>;

/** 面板里选项的固定顺序：受限在上。 */
export const ACCESS_SCOPE_OPTIONS: readonly ThreadAccessScopeValue[] = [
  ACCESS_SCOPE.RESTRICTED,
  ACCESS_SCOPE.FULL,
];
