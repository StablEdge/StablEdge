import { createContext, useContext } from "react";

/** ResponsiveToolbar 下发给按钮的排版状态；不在工具条里时为 null。 */
export interface ToolbarLayout {
  /** 放不下完整文字，按钮只显示图标。 */
  compact: boolean;
}

export const ToolbarLayoutContext = createContext<ToolbarLayout | null>(null);

/** 所在工具条的排版状态；不在 ResponsiveToolbar 里时为 null（按钮照常显示文字）。 */
export function useToolbarLayout(): ToolbarLayout | null {
  return useContext(ToolbarLayoutContext);
}

/** 所在工具条是否已收成只显示图标。 */
export function useToolbarCompact(): boolean {
  return useContext(ToolbarLayoutContext)?.compact ?? false;
}
