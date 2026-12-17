/** 主题图标包装层的常量（方案 2.10 / 3.5）。 */

export const THEME_ICON_KIND = {
  /** 单色：SVG 当遮罩，颜色取 currentColor，悬停 / 选中 / 明暗自动跟随。 */
  MASK: "mask",
  /** 彩色：PNG 或主题声明了 colored 的 SVG，按原图显示。 */
  IMAGE: "image",
} as const;

/** 主题资源一律由宿主字节转成 blob: 地址（方案 3.5 第 6 条），其他协议拒收。 */
export const THEME_ICON_URL_PREFIX = "blob:";
/** 会让 CSS `url("…")` 提前闭合或换行的字符。 */
export const THEME_ICON_URL_UNSAFE_CHARS = /["'\\()\s]/;

/** 与 lucide-react 0.468 Icon 的默认 size 一致。 */
export const LUCIDE_DEFAULT_SIZE = 24;

/** 主题图标的宿主元素样式，零特异性，组件上的 h-4 / w-4 等类名照样能覆盖尺寸。 */
export const THEMED_ICON_CLASS = {
  BASE: "se-themed-icon",
  MASK: "se-themed-icon--mask",
  IMAGE: "se-themed-icon--image",
  /** 与 lucide 一样带上 `lucide`，外层用 `.lucide` 选图标的样式继续生效。 */
  LUCIDE: "lucide",
  LUCIDE_NAME_PREFIX: "lucide-",
} as const;

export const THEMED_ICON_VAR = {
  SIZE_W: "--se-themed-icon-w",
  SIZE_H: "--se-themed-icon-h",
  URL: "--se-themed-icon-url",
  COLOR: "--se-themed-icon-color",
} as const;

/** 图标位的尺寸档（px），供主题作者按档出图；组件显式传了 size 时以组件为准。 */
export const ICON_SIZE_TIER = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
} as const;

export type IconSizeTier = keyof typeof ICON_SIZE_TIER;
