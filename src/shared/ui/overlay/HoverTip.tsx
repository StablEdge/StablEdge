import { useEffect, useRef, useState, type ReactNode } from "react";
import { OverlayShell, type OverlayTriggerRenderProps } from "./OverlayShell";

/** 悬停多久再出现：扫过去不闪。键盘聚焦时立即出现。 */
export const HOVER_TIP_DELAY_MS = 250;
const HOVER_TIP_OFFSET = 6;

/** 与停靠条轻提示（DockTip）同一套表面：浮层底色、细描边、圆角、主题阴影，深浅色跟主题。 */
const HOVER_TIP_CLASS =
  "pointer-events-none max-w-xs rounded-md border border-line-hairline bg-surface-overlay px-2 py-1 text-caption font-normal text-fg shadow-tooltip";

export interface HoverTipTriggerProps extends OverlayTriggerRenderProps {
  /** 展开到触发元素上：指针进出、聚焦失焦控制提示显隐。 */
  tipHandlers: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onFocus: () => void;
    onBlur: () => void;
  };
}

/**
 * 通用轻提示：代替原生 `title`（系统黑底直角、不跟主题）。挂到 body 的浮层，层级按所在浮层自动抬高，
 * 弹窗里也盖得住。提示只做补充说明；触发元素自己要有 aria-label。
 */
export function HoverTip({
  label,
  placement = "bottom",
  layerClassName,
  children,
}: {
  label: string;
  placement?: "top" | "bottom";
  /** 自定层级的 `z-*` 类：触发元素在自带高层级的全屏层里（如媒体查看器）时用，缺省按档位。 */
  layerClassName?: string;
  children: (props: HoverTipTriggerProps) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const tipHandlers = {
    onPointerEnter: () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setOpen(true), HOVER_TIP_DELAY_MS);
    },
    onPointerLeave: () => {
      window.clearTimeout(timer.current);
      setOpen(false);
    },
    onFocus: () => {
      window.clearTimeout(timer.current);
      setOpen(true);
    },
    onBlur: () => {
      window.clearTimeout(timer.current);
      setOpen(false);
    },
  };

  return (
    <OverlayShell
      open={open}
      onOpenChange={setOpen}
      role="tooltip"
      placement={placement}
      offset={HOVER_TIP_OFFSET}
      className={layerClassName ? `${HOVER_TIP_CLASS} ${layerClassName}` : HOVER_TIP_CLASS}
      trigger={(props) => children({ ...props, tipHandlers })}
    >
      {label}
    </OverlayShell>
  );
}
