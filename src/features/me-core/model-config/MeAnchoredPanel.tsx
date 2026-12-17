import { useState, type ReactNode } from "react";
import { OverlayShell } from "../../../shared/ui/overlay/OverlayShell";

/** 浮层：不描边，底色 + 浮层阴影（和对话里的雾下拉同一套 token）。 */
const PANEL_CLASS = "rounded-chat-panel bg-surface-overlay p-1 shadow-chat-pop";
const PANEL_OFFSET = 8;

/**
 * 按钮下方锚定的浮层（「管理服务商」菜单、「配置 Key」）。点外面或按 Esc 关；
 * 内容拿到 `close`，做完一步可以自己关。
 */
export function MeAnchoredPanel({
  label,
  triggerClassName,
  role = "dialog",
  placement = "bottom-end",
  widthClassName = "w-72",
  testId,
  children,
}: {
  /** 按钮里的内容（文字或图标加文字）。 */
  label: ReactNode;
  triggerClassName: string;
  role?: "dialog" | "menu";
  placement?: "bottom-start" | "bottom-end";
  widthClassName?: string;
  testId?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <OverlayShell
      open={open}
      onOpenChange={setOpen}
      role={role}
      placement={placement}
      offset={PANEL_OFFSET}
      className={`${PANEL_CLASS} ${widthClassName}`}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          aria-haspopup={role}
          aria-expanded={open}
          className={triggerClassName}
          data-testid={testId}
        >
          {label}
        </button>
      )}
    >
      {children(() => setOpen(false))}
    </OverlayShell>
  );
}
