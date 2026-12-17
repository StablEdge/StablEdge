import type { ReactNode } from "react";

/** 进行中流光（遮罩实现，文字与 SVG 图标同时生效），样式见 index.css。 */
export const ACTIVITY_SHIMMER_CLASS = "sd-shimmer-mask";

export interface ActivityShimmerProps {
  /** 进行中才流光；结束后原样显示，不换结构，避免定格时跳动。 */
  active: boolean;
  className?: string;
  children: ReactNode;
}

/** 把「图标 + 名称」包成一体：进行中整体扫过一道亮带，代表这一项还在跑。 */
export function ActivityShimmer({ active, className = "", children }: ActivityShimmerProps) {
  return (
    <span
      data-activity={active ? "active" : undefined}
      className={`${className} ${active ? ACTIVITY_SHIMMER_CLASS : ""}`}
    >
      {children}
    </span>
  );
}
