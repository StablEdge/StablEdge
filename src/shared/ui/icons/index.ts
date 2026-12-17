/**
 * 全部界面图标的唯一入口（方案 2.10）。组件名、props 与 lucide-react 完全一致，业务代码只把
 * `from "lucide-react"` 换成这里；`src/shared/ui/icons/` 以外直连 lucide-react 由 eslint
 * no-restricted-imports 与 check:structure 的 lucide-icons-only 拦下。
 *
 * - 登记表：registered/*.ts，按首字母分段，导出名即主题 manifest `icons.byName` 的键；
 *   没登记的图标从这里导不出来，类型检查直接不过——新加图标先登记。
 * - 图标位：iconSlots.ts + SlotIcon，按界面位置换（`icons.bySlot`），优先于图标名。
 * - 主题图标表：iconRegistry.ts，由 SkinBridge 写入 blob: 地址，这里只消费。
 */
export * from "./registered";
export type { LucideIcon, LucideProps } from "lucide-react";
export { SlotIcon, type SlotIconProps } from "./SlotIcon";
export {
  ICON_SLOT,
  ICON_SLOT_DEFAULTS,
  THEMEABLE_ICON_SLOTS,
  type IconSlot,
  type IconSlotSpec,
} from "./iconSlots";
export {
  clearThemeIcons,
  setThemeIcons,
  useThemeIcon,
  type ThemeIconSource,
  type ThemeIconTableInput,
} from "./iconRegistry";
export { ICON_SIZE_TIER, type IconSizeTier } from "./constants";
