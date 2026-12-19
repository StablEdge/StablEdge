import { useEffect, useState } from "react";
import type { ITheme } from "@xterm/xterm";
import { isMacOS } from "../../platform/os";
import { getFontSizePx, useThemeStore } from "../../stores/themeStore";
import { THEME_TOKEN, readThemeHexColor } from "../../shared/theme/themeTokens";
import { useUserThemeStore } from "../../features/theme/store/userThemeStore";
import {
  MONO_FONT_STACK,
  cssFontStack,
  getTypeScale,
  type TypeScaleTier,
} from "../../stores/typeScale";

/**
 * macOS 专属终端字体栈：全局 mono 栈里的 Consolas / Cascadia / 雅黑 mac 上都没有，会一路
 * 落到「苹方」——比例字体放进 xterm 等宽格子，窄字母两侧留出大空隙。这里先取用户装的编程
 * 字体，再落 mac 自带等宽的 SF Mono / Menlo / Monaco，中文最后才交给苹方。
 */
const MACOS_TERMINAL_FONT_STACK = [
  "JetBrains Mono",
  "Fira Code",
  "SF Mono",
  "Menlo",
  "Monaco",
  "PingFang SC",
  "monospace",
];

/** xterm 字体：Windows 与全局 mono 同栈，macOS 用上面的 mac 栈；末尾都带中文回退。 */
export const TERMINAL_FONT_FAMILY = cssFontStack(
  isMacOS() ? MACOS_TERMINAL_FONT_STACK : MONO_FONT_STACK,
);

/**
 * xterm 画在 canvas 上、读不到 CSS 变量，这里直接按显示设置取对应档的整数字号，
 * 保证终端和周围的 text-* 文字一起缩放。
 */
export function useTerminalFontPx(tier: TypeScaleTier): number {
  return useThemeStore((s) => getTypeScale(getFontSizePx(s.fontSize))[tier]);
}

/** xterm 画布透出宿主 terminal pane，由 CSS 工作区颜色常量统一着色。 */
const TERMINAL_BACKGROUND = "rgba(0, 0, 0, 0)";

const TERMINAL_THEME_LIGHT: ITheme = {
  background: TERMINAL_BACKGROUND,
  foreground: "#18181b",
  cursor: "#18181b",
  selectionBackground: "#dbeafe",
  black: "#27272a",
  red: "#dc2626",
  green: "#16803a",
  yellow: "#a16207",
  blue: "#2563eb",
  magenta: "#9333ea",
  cyan: "#0e7490",
  // 浅色终端需把 ANSI white 重映射为深灰；PowerShell 会用它绘制参数文本。
  white: "#52525b",
  brightBlack: "#71717a",
  brightRed: "#ef4444",
  brightGreen: "#16a34a",
  brightYellow: "#ca8a04",
  brightBlue: "#3b82f6",
  brightMagenta: "#a855f7",
  brightCyan: "#0891b2",
  brightWhite: "#18181b",
  scrollbarSliderBackground: "rgba(0, 0, 0, 0.15)",
  scrollbarSliderHoverBackground: "rgba(0, 0, 0, 0.25)",
  scrollbarSliderActiveBackground: "rgba(0, 0, 0, 0.35)",
};

const TERMINAL_THEME_DARK: ITheme = {
  background: TERMINAL_BACKGROUND,
  foreground: "#d8d8de",
  cursor: "#d8d8de",
  selectionBackground: "#343946",
  black: "#18181b",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#d4d4d8",
  brightBlack: "#71717a",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde047",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#fafafa",
  scrollbarSliderBackground: "rgba(255, 255, 255, 0.15)",
  scrollbarSliderHoverBackground: "rgba(255, 255, 255, 0.25)",
  scrollbarSliderActiveBackground: "rgba(255, 255, 255, 0.35)",
};

/** 主题可改的终端颜色：每项读当前 CSS 变量，读不到就用内置值。 */
const THEMED_TERMINAL_COLORS = [
  ["foreground", THEME_TOKEN.TERMINAL_FG],
  ["cursor", THEME_TOKEN.TERMINAL_CURSOR],
  ["selectionBackground", THEME_TOKEN.TERMINAL_SELECTION],
  ["scrollbarSliderBackground", THEME_TOKEN.SCROLLBAR_THUMB],
  ["scrollbarSliderHoverBackground", THEME_TOKEN.SCROLLBAR_THUMB_HOVER],
  ["scrollbarSliderActiveBackground", THEME_TOKEN.SCROLLBAR_THUMB_ACTIVE],
] as const satisfies ReadonlyArray<readonly [keyof ITheme, string]>;

export function terminalTheme(isDark: boolean): ITheme {
  const theme: ITheme = { ...(isDark ? TERMINAL_THEME_DARK : TERMINAL_THEME_LIGHT) };
  for (const [key, token] of THEMED_TERMINAL_COLORS) {
    const color = readThemeHexColor(token);
    if (color) theme[key] = color;
  }
  return theme;
}

/**
 * 终端配色版本号：根节点 class 变了（明暗切换已落到 DOM）或用户主题重新注入样式时加一。
 * 放进设置 `term.options.theme` 的 effect 依赖里，保证重读 CSS 变量时新值已经生效。
 */
export function useTerminalThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    const unsubscribe = useUserThemeStore.subscribe((state, prev) => {
      if (state.runtime.revision !== prev.runtime.revision) bump();
    });
    return () => {
      observer.disconnect();
      unsubscribe();
    };
  }, []);
  return version;
}
