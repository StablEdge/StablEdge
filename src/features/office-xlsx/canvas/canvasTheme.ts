/**
 * 画布配色（设计附录 A.4）：readCanvasPalette() 返回固定字段的配色对象，主题变化只走 refreshPalette()。
 * 字段名与批 4 的 XlsxForcedPalette（polish/forcedColorsPalette.ts）一一对应，高对比时直接替换返回值。
 * 平时从主题 CSS 变量读（index.css 的 :root / .dark），根元素 class / style 变了（切深浅色、换主题）就重读。
 * 格子区是文档纸面（--doc-paper-*，白纸深字、深色也不反转，照 Office）；行列表头仍跟主题。
 */
import { readForcedCanvasPalette, subscribeForcedColors } from "../polish/forcedColorsPalette";
import type { XlsxCanvasPalette } from "./canvasPalette";

export type { XlsxCanvasPalette } from "./canvasPalette";

/** 平时活动格框 2 CSS 像素（高对比 3，见批 4 常量）。 */
const ACTIVE_BORDER_PX = 2;
/** 公式引用色个数，对应 --xlsx-ref-1 ～ --xlsx-ref-8（没定义时用强调色）。 */
const REF_COLOR_COUNT = 8;
/** 选区底色：强调色按这个比例混进背景（照 Excel 的淡蓝）。 */
const SELECTION_FILL_PERCENT = 14;
const HEADER_SELECTED_PERCENT = 22;
const GRIDLINE_PERCENT = 14;

/** 读不到变量时（测试环境）用的浅色值。 */
const FALLBACK = {
  surface: "#ffffff",
  fg: "#18181b",
  paper: "#ffffff",
  ink: "#18181b",
  fgMuted: "#5f5f69",
  accent: "#1677ff",
  headerBg: "#f9fafb",
} as const;

function cssVar(style: CSSStyleDeclaration | null, name: string, fallback: string): string {
  return style?.getPropertyValue(name).trim() || fallback;
}

type Rgba = [number, number, number, number];
const HEX_SHORT = 3;
const HEX_RADIX = 16;
const CHANNEL_MAX = 255;
const PERCENT = 100;
const TRANSPARENT: Rgba = [0, 0, 0, 0];

/** 只认 #rgb / #rrggbb / rgb() / rgba()（主题变量都是这几种）；认不出返回 null。 */
function parseColor(color: string): Rgba | null {
  if (color === "transparent") return TRANSPARENT;
  const hex = color.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const full = hex.length === HEX_SHORT ? [...hex].map((ch) => ch + ch).join("") : hex;
    const channels = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), HEX_RADIX));
    return [channels[0], channels[1], channels[2], 1];
  }
  const rgb = color
    .match(/^rgba?\(([^)]+)\)$/i)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (rgb && rgb.length >= HEX_SHORT && rgb.every(Number.isFinite))
    return [rgb[0], rgb[1], rgb[2], rgb[3] ?? 1];
  return null;
}

/** color 按 percent% 混进 base（同 CSS color-mix in srgb）；认不出时直接用 color。 */
function mix(color: string, base: string, percent: number): string {
  const a = parseColor(color);
  const b = parseColor(base);
  // 认不出的写法（如 color-mix、oklch）交给画布自己解析
  if (!a || !b) return `color-mix(in srgb, ${color} ${percent}%, ${base})`;
  const p = percent / PERCENT;
  const alpha = a[3] * p + b[3] * (1 - p);
  if (alpha === 0) return "transparent";
  // 预乘 alpha 再混，和 CSS 一致（混进透明色时不发黑）
  const channel = (i: number) =>
    Math.round(Math.min(CHANNEL_MAX, (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / alpha));
  return `rgba(${channel(0)}, ${channel(1)}, ${channel(2)}, ${alpha.toFixed(3)})`;
}

function readThemePalette(): XlsxCanvasPalette {
  const style = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  const surface = cssVar(style, "--surface", FALLBACK.surface);
  const themeText = cssVar(style, "--fg", FALLBACK.fg);
  const background = cssVar(style, "--doc-paper-bg", FALLBACK.paper);
  const text = cssVar(style, "--doc-paper-ink", FALLBACK.ink);
  const muted = cssVar(style, "--fg-muted", FALLBACK.fgMuted);
  const accent = cssVar(style, "--wna-primary", FALLBACK.accent);
  const refColors = Array.from({ length: REF_COLOR_COUNT }, (_, i) =>
    cssVar(style, `--xlsx-ref-${i + 1}`, accent),
  );
  return {
    background,
    text,
    gridline: cssVar(style, "--doc-paper-gridline", mix(text, background, GRIDLINE_PERCENT)),
    headerGridline: mix(themeText, surface, GRIDLINE_PERCENT),
    headerBackground: cssVar(style, "--xlsx-header-bg", FALLBACK.headerBg),
    headerText: muted,
    headerSelectedBackground: mix(accent, surface, HEADER_SELECTED_PERCENT),
    headerSelectedText: accent,
    selectionFill: mix(accent, "transparent", SELECTION_FILL_PERCENT),
    selectionText: text,
    activeBorder: accent,
    activeBorderPx: ACTIVE_BORDER_PX,
    fillHandle: accent,
    marquee: accent,
    refColors,
    objectHandle: accent,
    drawCellFills: true,
    drawDataBars: true,
  };
}

let cached: XlsxCanvasPalette | null = null;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | null = null;

export function readCanvasPalette(): XlsxCanvasPalette {
  const forced = readForcedCanvasPalette();
  if (forced) return forced;
  cached ??= readThemePalette();
  return cached;
}

/** 主题变了：丢掉缓存、通知各网格重画。 */
export function refreshPalette(): void {
  cached = null;
  for (const listener of [...listeners]) listener();
}

function startWatching(): () => void {
  const stopForced = subscribeForcedColors(refreshPalette);
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return stopForced;
  const observer = new MutationObserver(refreshPalette);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });
  return () => {
    observer.disconnect();
    stopForced();
  };
}

/** 网格挂载时订阅配色变化；最后一个退订时停止监听。 */
export function subscribePalette(listener: () => void): () => void {
  listeners.add(listener);
  unsubscribe ??= startWatching();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribe?.();
      unsubscribe = null;
    }
  };
}
