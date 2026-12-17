import type { ReactNode } from "react";

export interface SplitLayoutProps {
  /** 左栏（列表）。 */
  primary: ReactNode;
  /** 右栏（详情）。 */
  secondary: ReactNode;
  /** 左栏固定宽度（px）；由调用方的常量给出。 */
  primaryWidthPx: number;
  /** 两栏的无障碍名称（已翻译）。 */
  primaryLabel?: string;
  secondaryLabel?: string;
  /** 中间的 1px 分隔线；雾浮层里靠底色区分两栏时传 false。默认保留。 */
  divided?: boolean;
  /** 右栏额外的类名（如右栏铺一层底色）。 */
  secondaryClassName?: string;
}

/**
 * 左右分栏：左栏固定宽度、自身滚动，右栏占满剩余宽度、自身滚动；中间默认一条 1px 分隔线。
 * 原公告面板的「左版本列表 + 右正文」与消息中心的「左列表 + 右详情」共用。
 */
export function SplitLayout({
  primary,
  secondary,
  primaryWidthPx,
  primaryLabel,
  secondaryLabel,
  divided = true,
  secondaryClassName,
}: SplitLayoutProps) {
  return (
    <div className="flex min-h-0 flex-1">
      <section
        aria-label={primaryLabel}
        data-split-pane="primary"
        style={{ width: primaryWidthPx }}
        className={`flex min-h-0 shrink-0 flex-col ${divided ? "border-r border-line" : ""}`}
      >
        {primary}
      </section>
      <section
        aria-label={secondaryLabel}
        data-split-pane="secondary"
        className={`flex min-h-0 min-w-0 flex-1 flex-col ${secondaryClassName ?? ""}`}
      >
        {secondary}
      </section>
    </div>
  );
}
