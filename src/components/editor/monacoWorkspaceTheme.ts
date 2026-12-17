// 仅被懒加载的 Monaco 块引用（主编辑器、并排 diff），不会把 monaco 拉进主包。
import * as monaco from "monaco-editor";
import { MONACO_SCROLLBAR_COLORS_DARK, MONACO_SCROLLBAR_COLORS_LIGHT } from "./constants";
import { THEME_TOKEN, readThemeHexColor } from "../../shared/theme/themeTokens";
import { useUserThemeStore } from "../../features/theme/store/userThemeStore";

const THEME_DARK = "stabledge-workspace-neutral-soft-dark";
const THEME_LIGHT = "stabledge-workspace-neutral-soft-light";
const TRANSPARENT = "#00000000";
let workspaceThemesDefined = false;

type MonacoColors = Record<string, string>;

/** 滚动条始终跟 `--scrollbar-thumb*`（官方主题下与内置常量同值）。 */
const SCROLLBAR_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["scrollbarSlider.background", THEME_TOKEN.SCROLLBAR_THUMB],
  ["scrollbarSlider.hoverBackground", THEME_TOKEN.SCROLLBAR_THUMB_HOVER],
  ["scrollbarSlider.activeBackground", THEME_TOKEN.SCROLLBAR_THUMB_ACTIVE],
];

/** 只在用户主题生效时覆盖：官方默认保持 vs / vs-dark 原本的文字、行号、光标色。 */
const USER_THEME_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["editor.foreground", THEME_TOKEN.FG],
  ["editorLineNumber.foreground", THEME_TOKEN.FG_SUBTLE],
  ["editorLineNumber.activeForeground", THEME_TOKEN.FG_SECONDARY],
  ["editorCursor.foreground", THEME_TOKEN.TERMINAL_CURSOR],
];

/**
 * 定位 / 查找类高亮改用品牌蓝（Monaco 内置是黄色 / 橙色，黄色只留给提醒）。
 * 值是拼在主色后面的十六进制透明度：底色类只叠一层淡蓝，正文在深浅两套主题下照常看得清。
 */
const BRAND_HIGHLIGHT_ALPHA: ReadonlyArray<readonly [string, string]> = [
  ["editor.rangeHighlightBackground", "33"],
  ["editor.symbolHighlightBackground", "40"],
  ["editor.findMatchHighlightBackground", "40"],
  ["editor.findMatchBackground", "80"],
  ["peekViewEditor.matchHighlightBackground", "40"],
  ["peekViewResult.matchHighlightBackground", "40"],
  ["editorOverviewRuler.findMatchForeground", "99"],
  ["minimap.findMatchHighlight", "cc"],
  ["editorLightBulb.foreground", "ff"],
];
const HEX_RGB_LENGTH = 7;

function readBrandHighlights(): MonacoColors {
  const primary = readThemeHexColor(THEME_TOKEN.PRIMARY);
  if (!primary) return {};
  const rgb = primary.slice(0, HEX_RGB_LENGTH);
  return Object.fromEntries(BRAND_HIGHLIGHT_ALPHA.map(([key, alpha]) => [key, `${rgb}${alpha}`]));
}

function isDarkRoot(): boolean {
  return document.documentElement.classList.contains("dark");
}

function readColors(tokens: ReadonlyArray<readonly [string, string]>): MonacoColors {
  const out: MonacoColors = {};
  for (const [key, token] of tokens) {
    const color = readThemeHexColor(token);
    if (color) out[key] = color;
  }
  return out;
}

function defineWorkspaceTheme(dark: boolean, themed: MonacoColors): void {
  monaco.editor.defineTheme(dark ? THEME_DARK : THEME_LIGHT, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": TRANSPARENT,
      "editorGutter.background": TRANSPARENT,
      ...(dark ? MONACO_SCROLLBAR_COLORS_DARK : MONACO_SCROLLBAR_COLORS_LIGHT),
      ...themed,
    },
  });
}

/**
 * 按当前 CSS 变量重定义当前明暗模式的工作区主题。CSS 只能读到当前模式的值，
 * 另一模式等切过去（class 变化）时再刷新。
 */
export function refreshWorkspaceTheme(): void {
  const hasUserTheme = useUserThemeStore.getState().payload !== null;
  const themed = {
    ...readColors(SCROLLBAR_TOKENS),
    ...readBrandHighlights(),
    ...(hasUserTheme ? readColors(USER_THEME_TOKENS) : {}),
  };
  defineWorkspaceTheme(isDarkRoot(), themed);
}

/** Monaco 画布保持透明，编辑器底色统一由 CSS 工作区颜色常量提供。 */
export function ensureWorkspaceThemes(): void {
  if (!workspaceThemesDefined) {
    defineWorkspaceTheme(false, {});
    defineWorkspaceTheme(true, {});
    workspaceThemesDefined = true;
  }
  // 没有编辑器挂着时切过明暗或换过主题，新建编辑器前补一次。
  refreshWorkspaceTheme();
}

/** 按根节点 `.dark` class 取工作区主题名。 */
export function currentWorkspaceTheme(): string {
  return isDarkRoot() ? THEME_DARK : THEME_LIGHT;
}

function applyWorkspaceTheme(): void {
  refreshWorkspaceTheme();
  monaco.editor.setTheme(currentWorkspaceTheme());
}

/** 根节点 class 变化或用户主题重新注入样式时刷新 Monaco 主题；返回解除观察的函数。 */
export function watchWorkspaceTheme(): () => void {
  const observer = new MutationObserver(applyWorkspaceTheme);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  const unsubscribe = useUserThemeStore.subscribe((state, prev) => {
    if (state.runtime.revision !== prev.runtime.revision) applyWorkspaceTheme();
  });
  return () => {
    observer.disconnect();
    unsubscribe();
  };
}
