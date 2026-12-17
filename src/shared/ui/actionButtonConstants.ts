/**
 * ActionButton / InlineBadge 的样式档位（只用语义 token，无描边）。
 * 设计稿 11-03 第七节：浅底色、悬停变亮，不做 antd 那种带描边的白底按钮、蓝色主按钮。
 */

export const ACTION_BUTTON_VARIANT = {
  SOFT: "soft",
  PRIMARY: "primary",
  DANGER: "danger",
  GHOST: "ghost",
} as const;
export type ActionButtonVariant =
  (typeof ACTION_BUTTON_VARIANT)[keyof typeof ACTION_BUTTON_VARIANT];

export const ACTION_BUTTON_BASE_CLASS =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-button px-2.5 text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

export const ACTION_BUTTON_VARIANT_CLASS: Readonly<Record<ActionButtonVariant, string>> = {
  [ACTION_BUTTON_VARIANT.SOFT]:
    "bg-surface-hover text-fg-secondary hover:bg-surface-active hover:text-fg",
  [ACTION_BUTTON_VARIANT.PRIMARY]: "bg-brand-500 text-on-accent hover:bg-brand-600",
  [ACTION_BUTTON_VARIANT.DANGER]: "bg-surface-hover text-danger hover:bg-danger-soft",
  [ACTION_BUTTON_VARIANT.GHOST]:
    "bg-transparent text-fg-secondary hover:bg-surface-hover hover:text-fg",
};

/**
 * 行内数字的配色：标题、页签后面的个数只是灰字、不带底（设计稿 11-12 ⑲）。
 * 要人动手的数字用 `UnreadBadge`，不在这里加实色档；蓝底数字已经退役。
 */
export const INLINE_BADGE_TONE = {
  MUTED: "text-fg-subtle",
  /** 跟着所在文字走（选中的页签文字变深，数字一起变深）。 */
  CURRENT: "text-current",
} as const;
export type InlineBadgeTone = (typeof INLINE_BADGE_TONE)[keyof typeof INLINE_BADGE_TONE];

export const INLINE_BADGE_BASE_CLASS =
  "inline-flex min-w-4 shrink-0 items-center justify-center rounded-full text-micro font-medium leading-none";
