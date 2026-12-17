import { useRef, type CSSProperties, type ReactNode } from "react";

import {
  ACCOUNT_MENU_SCROLL_AREA_CLASS,
  ACCOUNT_MENU_SCROLL_FADE_PX,
  SCROLL_AREA_MAX_HEIGHT_VAR,
  SCROLL_FADE_BOTTOM_VAR,
  SCROLL_FADE_TOP_VAR,
} from "./constants";
import { useScrollEdges } from "./useScrollEdges";

export interface ScrollFadeAreaProps {
  children: ReactNode;
  /** 外层滚动容器的布局类（如 `min-h-0 flex-1`）。 */
  className?: string;
  /** 内容包裹层的类（内边距、间距）。 */
  contentClassName?: string;
  /** 可选限高（任意 CSS 长度表达式）；不给时由父级 flex 布局约束。 */
  maxHeight?: string;
  /** 渐隐遮罩高度（任意 CSS 长度表达式）；不给时用默认像素值。 */
  fadeSize?: string;
  testId?: string;
}

const NO_FADE = "0px";
const DEFAULT_FADE = `${ACCOUNT_MENU_SCROLL_FADE_PX}px`;

/** 账户菜单里的纵向滚动区：还能继续滚的那一侧显示渐隐遮罩，滚到头就去掉。 */
export function ScrollFadeArea({
  children,
  className,
  contentClassName,
  maxHeight,
  fadeSize = DEFAULT_FADE,
  testId,
}: ScrollFadeAreaProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { canScrollUp, canScrollDown } = useScrollEdges(scrollRef, contentRef);
  const vars: Record<string, string> = {
    [SCROLL_FADE_TOP_VAR]: canScrollUp ? fadeSize : NO_FADE,
    [SCROLL_FADE_BOTTOM_VAR]: canScrollDown ? fadeSize : NO_FADE,
  };
  if (maxHeight) vars[SCROLL_AREA_MAX_HEIGHT_VAR] = maxHeight;

  return (
    <div
      ref={scrollRef}
      data-testid={testId}
      data-fade-top={canScrollUp}
      data-fade-bottom={canScrollDown}
      className={`${ACCOUNT_MENU_SCROLL_AREA_CLASS} ${className ?? ""}`}
      style={vars as CSSProperties}
    >
      <div ref={contentRef} className={contentClassName}>
        {children}
      </div>
    </div>
  );
}
