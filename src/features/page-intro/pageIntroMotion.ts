/**
 * 开场动画的纯计算：缓动、时间分段、颜色。四个场景共用，不碰 DOM 以外的状态。
 */

export const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v));
/** t 落在 [a, b] 里的进度，0 → 1。 */
export const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a));
export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
export const easeOut = (k: number): number => 1 - Math.pow(1 - k, 3);
export const easeIn = (k: number): number => k * k * k;
export const easeInOut = (k: number): number =>
  k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
export const expoOut = (k: number): number => (k >= 1 ? 1 : 1 - Math.pow(2, -10 * k));
export const easeOutBack = (k: number): number => {
  const c = 1.25;
  return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
};
/** 写进 style 的数字保留两位，避免一长串小数。 */
export const n2 = (v: number): number => Math.round(v * 100) / 100;

export function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";

export type Rgb = readonly [number, number, number];

const GRAY: Rgb = [128, 128, 128];

/** 解析 `#rgb` / `#rrggbb` / `rgb()` / `rgba()`；解析不了时退回中灰。 */
export function parseColor(value: string): Rgb {
  const v = value.trim();
  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return GRAY;
}

export function rgba(color: Rgb, alpha: number): string {
  return `rgba(${color[0]},${color[1]},${color[2]},${n2(clamp(alpha))})`;
}

/**
 * 画布上用的颜色，全部取自 `index.css` 的 token：主色（--wna-primary，暗色下会变亮）、
 * 主色浅阶（渐变的另一端）和三档中性灰。只有主色和灰两种含义。
 */
export interface IntroColors {
  brand: Rgb;
  brandLight: Rgb;
  fg: Rgb;
  muted: Rgb;
  subtle: Rgb;
  dark: boolean;
  /** 画布文字用的字号（px），读 --fs-caption，跟着显示设置缩放。 */
  captionPx: number;
  /** 页面级标题字号（px），读 --fs-title；开场里放大的展示字按它乘倍数。 */
  titlePx: number;
  fontFamily: string;
}

/**
 * 开场展示用的大字（拨轮上的能力名、清单顶部的统计数字），随 --fs-title 缩放，不写死像素。
 * 只用在这两处图形化的文字上；标题、说明等普通文字一律用语义字号档。
 */
export const INTRO_DISPLAY_SCALE = {
  /** 拨轮那一行大字：默认 22px 档约 53px。 */
  wheel: 2.4,
  /** 统计数字：默认档约 33px。 */
  stat: 1.5,
} as const;

/**
 * 标题上方小号标签（kicker）的样式，开场外壳和能力页拨轮共用。
 * 字距用语义 token `tracking-kicker`（index.css 的 --tracking-kicker）：拉丁字母放宽，中日韩、阿拉伯文、泰文、孟加拉文界面不加字距。
 */
export const INTRO_KICKER_CLASS =
  "inline-flex items-center gap-2.5 text-micro font-semibold uppercase tracking-kicker text-fg-muted";

export function readIntroColors(el: Element | null = null): IntroColors {
  const root = typeof document === "undefined" ? null : document.documentElement;
  const style = root ? getComputedStyle(el ?? root) : null;
  const read = (name: string) => style?.getPropertyValue(name) ?? "";
  const caption = Number.parseFloat(read("--fs-caption"));
  const title = Number.parseFloat(read("--fs-title"));
  const body = typeof document === "undefined" ? null : document.body;
  return {
    brand: parseColor(read("--wna-primary")),
    brandLight: parseColor(read("--brand-300")),
    fg: parseColor(read("--fg")),
    muted: parseColor(read("--fg-muted")),
    subtle: parseColor(read("--fg-subtle")),
    dark: !!root?.classList.contains("dark") || root?.getAttribute("data-theme") === "dark",
    captionPx: Number.isFinite(caption) && caption > 0 ? caption : 12,
    titlePx: Number.isFinite(title) && title > 0 ? title : 22,
    fontFamily: (body && getComputedStyle(body).fontFamily) || "sans-serif",
  };
}
