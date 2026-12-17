import type { LucideIcon } from "../../../shared/ui/icons";

export type OpenMenuEntry = {
  id: string;
  label: string;
  icon: LucideIcon;
  /**
   * 真实应用图标（PNG data URL，宿主导出）。有值时优先于 `icon`：
   * 用户默认浏览器是 Edge 还是 Chrome，菜单上就该看到哪一家的图标。
   */
  iconSrc?: string;
  /** 内置品牌图标（内联 SVG，随主题颜色）；优先于 `iconSrc`。 */
  iconHtml?: string | null;
  run?: () => unknown;
  /** 占位行（如"正在查找"），不可点。 */
  placeholder?: boolean;
  /** 当前生效的默认打开方式：菜单里标「默认」。 */
  isDefault?: boolean;
  /** 勾选项：点击只切换，不关菜单。 */
  toggle?: { checked: boolean; onToggle: () => void };
  disabled?: boolean;
  danger?: boolean;
};

export type OpenMenuGroups = OpenMenuEntry[][];
