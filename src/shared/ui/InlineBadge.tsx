import {
  INLINE_BADGE_BASE_CLASS,
  INLINE_BADGE_TONE,
  type InlineBadgeTone,
} from "./actionButtonConstants";
import { UNREAD_BADGE_MAX } from "./unreadBadgeConstants";

export interface InlineBadgeProps {
  /** 未读数；为 0 或负数时不渲染。 */
  count: number;
  /** 超出显示 `max+`；默认与标题栏角标同一上限（99）。 */
  max?: number;
  tone?: InlineBadgeTone;
  /** 读屏用的完整说法（如「3 条未读」），视觉上隐藏。 */
  label?: string;
}

/** 行内版 UnreadBadge：跟在文字后面（筛选页签、消息行），不绝对定位。 */
export function InlineBadge({
  count,
  max = UNREAD_BADGE_MAX,
  tone = INLINE_BADGE_TONE.MUTED,
  label,
}: InlineBadgeProps) {
  if (count <= 0) return null;
  return (
    <span data-inline-badge className={`${INLINE_BADGE_BASE_CLASS} ${tone}`}>
      <span aria-hidden={label ? true : undefined}>{count > max ? `${max}+` : String(count)}</span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}
