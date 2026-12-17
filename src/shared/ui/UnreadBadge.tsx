import {
  UNREAD_BADGE_BASE_CLASS,
  UNREAD_BADGE_DIGITS_CLASS,
  UNREAD_BADGE_MAX,
  UNREAD_BADGE_TONE,
  type UnreadBadgePlacement,
  type UnreadBadgeTone,
} from "./unreadBadgeConstants";

export interface UnreadBadgeProps {
  /** 计数；为 0 或负数时不渲染。 */
  count: number;
  /** 最大展示数字，超出显示 `max+`；默认 `UNREAD_BADGE_MAX`（99）。 */
  max?: number;
  /** 配色档位，默认 `UNREAD_BADGE_TONE.DANGER`。 */
  tone?: UnreadBadgeTone;
  /** 挂法；不给时不带定位类，由宿主自己放（如按钮里的角标、卡片角上的角标）。 */
  placement?: UnreadBadgePlacement;
  /** 宿主附加的类（卡片角上的定位、2px 留缝的描边色等）。 */
  className?: string;
  /** 悬停说明。 */
  title?: string;
  /** 读屏用的完整说法（如「3 条未读」）；给了就把数字本身对读屏隐藏。 */
  label?: string;
  testId?: string;
}

/** 计数角标：全应用只有这一种外形，入口之间只靠 `tone` 和 `placement` 区分。 */
export function UnreadBadge({
  count,
  max = UNREAD_BADGE_MAX,
  tone = UNREAD_BADGE_TONE.DANGER,
  placement,
  className,
  title,
  label,
  testId,
}: UnreadBadgeProps) {
  if (count <= 0) return null;
  const classes = [UNREAD_BADGE_BASE_CLASS, tone, placement, className].filter(Boolean).join(" ");
  return (
    <span data-unread-badge className={classes} title={title} data-testid={testId}>
      <span className={UNREAD_BADGE_DIGITS_CLASS} aria-hidden={label ? true : undefined}>
        {count > max ? `${max}+` : String(count)}
      </span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}
