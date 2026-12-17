import type { HTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "./icons";
import {
  KIND_AVATAR_BADGE_CLASS,
  KIND_AVATAR_BASE_CLASS,
  KIND_AVATAR_ICON_RATIO,
  KIND_AVATAR_TONE_CLASS,
  type KindAvatarTone,
} from "./kindAvatarConstants";

export interface KindAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  tone: KindAvatarTone;
  /** 边长（px），由调用方的尺寸常量给出（Tailwind 任意值不能拼接，走 style）。 */
  sizePx: number;
  /** 显示名：没有 icon 时取第一个字（同事头像）。 */
  name?: string;
  /** 类型图标（公告、通知、agent…）；给了就不显示首字。 */
  icon?: LucideIcon;
  /** 右下角来源角标（更小更淡）；与类型重复时不传。 */
  badge?: ReactNode;
  /** 圆形本体上的 data 属性（测试 / 定位用）。 */
  circleProps?: Partial<Record<`data-${string}`, string>>;
}

/** 圆形类型头像：同事显示首字，其余显示类型图标，底色按语义档位。纯装饰，读屏隐藏。 */
export function KindAvatar({
  tone,
  sizePx,
  name,
  icon: Icon,
  badge,
  circleProps,
  className,
  ...props
}: KindAvatarProps) {
  return (
    <span {...props} aria-hidden="true" className={`relative shrink-0 ${className ?? ""}`}>
      <span
        {...circleProps}
        style={{ width: sizePx, height: sizePx }}
        className={`${KIND_AVATAR_BASE_CLASS} ${KIND_AVATAR_TONE_CLASS[tone]}`}
      >
        {Icon ? (
          <Icon size={Math.round(sizePx * KIND_AVATAR_ICON_RATIO)} />
        ) : (
          (Array.from(name ?? "")[0] ?? "")
        )}
      </span>
      {badge ? <span className={KIND_AVATAR_BADGE_CLASS}>{badge}</span> : null}
    </span>
  );
}
