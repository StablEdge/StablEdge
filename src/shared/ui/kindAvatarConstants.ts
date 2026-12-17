/**
 * 圆形类型头像（KindAvatar）的配色档位：只用语义 token 的浅底 + 同色字，明暗由 index.css 切换。
 * 业务侧按「这一行是什么」选档：公告 brand、通知 info、工单 warning、同事 success，
 * agent / 外部来源（飞书、GitHub）等其余一律 neutral。
 */
export const KIND_AVATAR_TONE = {
  BRAND: "brand",
  INFO: "info",
  WARNING: "warning",
  SUCCESS: "success",
  NEUTRAL: "neutral",
} as const;
export type KindAvatarTone = (typeof KIND_AVATAR_TONE)[keyof typeof KIND_AVATAR_TONE];

export const KIND_AVATAR_TONE_CLASS: Readonly<Record<KindAvatarTone, string>> = {
  [KIND_AVATAR_TONE.BRAND]: "bg-brand-soft text-brand",
  [KIND_AVATAR_TONE.INFO]: "bg-info-soft text-info",
  [KIND_AVATAR_TONE.WARNING]: "bg-warning-soft text-warning",
  [KIND_AVATAR_TONE.SUCCESS]: "bg-success-soft text-success",
  // surface-hover 在浮层底色上明暗两套都看得出（chat-inset 在暗色下与浮层几乎同色）。
  [KIND_AVATAR_TONE.NEUTRAL]: "bg-surface-hover text-fg-secondary",
};

export const KIND_AVATAR_BASE_CLASS =
  "flex shrink-0 items-center justify-center rounded-full text-caption font-semibold leading-none";

/** 右下角来源角标：比头像小一圈、更淡；与头像类型重复时调用方不传。 */
export const KIND_AVATAR_BADGE_CLASS =
  "absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-surface-overlay text-fg-subtle";

/** 头像里图标占边长的比例（32 → 16）。 */
export const KIND_AVATAR_ICON_RATIO = 0.5;
