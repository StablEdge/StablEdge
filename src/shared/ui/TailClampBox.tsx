import type { CSSProperties, ReactNode, Ref } from "react";
import {
  TAIL_CLAMP_COLLAPSED_CLASS,
  TAIL_CLAMP_DEFAULT_LINES,
  TAIL_CLAMP_FADE_CLASS,
  TAIL_CLAMP_LINES_VAR,
  TAIL_CLAMP_STATE_FULL,
  TAIL_CLAMP_STATE_TAIL,
} from "./tailClampConstants";

export interface TailClampBoxProps {
  children: ReactNode;
  /** 收起态显示的行数（按当前行高 `lh` 计）。 */
  lines?: number;
  /** 展开全部：改用 `expandedClassName` 的限高与滚动。 */
  expanded?: boolean;
  /** 展开态的限高 / 滚动类，例如 `max-h-80 overflow-auto`。 */
  expandedClassName?: string;
  /** 收起态顶部渐隐，提示上方还有内容；内容不超出时调用方应关掉。 */
  fade?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
  "data-testid"?: string;
}

/**
 * 尾部限高预览：收起时只露出最后几行、贴底跟随最新内容，高度封顶不随内容增长；
 * 展开时交给调用方给的限高类（通常可滚动）。纯 CSS 实现，不测量内容高度，
 * 内容从实时流切到最终结果时只要仍在同一个容器里，高度就不会跳。
 */
export function TailClampBox({
  children,
  lines = TAIL_CLAMP_DEFAULT_LINES,
  expanded = false,
  expandedClassName = "",
  fade = false,
  className = "",
  ref,
  "data-testid": testId,
}: TailClampBoxProps) {
  const style = expanded ? undefined : ({ [TAIL_CLAMP_LINES_VAR]: lines } as CSSProperties);
  const stateClass = expanded
    ? expandedClassName
    : `${TAIL_CLAMP_COLLAPSED_CLASS} ${fade ? TAIL_CLAMP_FADE_CLASS : ""}`;
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-state={expanded ? TAIL_CLAMP_STATE_FULL : TAIL_CLAMP_STATE_TAIL}
      style={style}
      className={`${stateClass} ${className}`}
    >
      {/* 包一层：多个子块作为一个整体贴底，溢出部分统一从顶部裁掉。 */}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
