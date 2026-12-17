import type { ReactNode } from "react";
import { OverlayShell, type OverlayTriggerRenderProps } from "./overlay/OverlayShell";
import {
  TITLEBAR_PANEL_BOUNDARY_PADDING,
  TITLEBAR_PANEL_CLASS,
  TITLEBAR_PANEL_OFFSET,
} from "./titlebarPanelConstants";

export interface TitlebarPanelShellProps {
  /** 是否展开；开合状态由业务 store 持有。 */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 浮层的无障碍名称（已翻译的文案）。 */
  ariaLabel: string;
  /** 标题栏按钮；必须把 `ref` 和 `getReferenceProps()` 挂到按钮上，浮层才能跟随定位。 */
  trigger: (props: OverlayTriggerRenderProps) => ReactNode;
  /** 面板内容（头部、列表等），外壳只管表面、宽度和定位。 */
  children: ReactNode;
}

/**
 * 标题栏下拉面板外壳（消息、待办共用）：走 OverlayShell，portal 到 body、带 data-window-control、
 * 跟随按钮并限制在窗口内、Esc / 点外部关闭、关闭后焦点回按钮、打开期间挂起内嵌浏览器视图。
 */
export function TitlebarPanelShell({
  open,
  onOpenChange,
  ariaLabel,
  trigger,
  children,
}: TitlebarPanelShellProps) {
  return (
    <OverlayShell
      open={open}
      onOpenChange={onOpenChange}
      placement="bottom-end"
      offset={TITLEBAR_PANEL_OFFSET}
      boundaryPadding={TITLEBAR_PANEL_BOUNDARY_PADDING}
      className={TITLEBAR_PANEL_CLASS}
      floatingProps={{ "aria-label": ariaLabel }}
      trigger={trigger}
    >
      {children}
    </OverlayShell>
  );
}
