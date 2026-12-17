/**
 * 主题的尺寸参数（`layout.sidebarWidth / chatColumn / composerMinHeight / bubbleMaxWidth`，方案 2.8）。
 *
 * 只在主题生效期间覆盖，不写进用户偏好：卸掉主题就回到用户自己的设置。
 * - 输入框最小高度、用户气泡最大宽度写成 `:root` 级 CSS 变量，跟主题 token 样式放在同一段里，
 *   组件用 `var(--theme-…, 原默认值)` 引用，没有主题时取原默认值。
 * - 侧栏宽度、对话区宽度档位要参与 JS 计算（最小宽度、档位判定），放进 store 由 hook 读。
 *
 * 宿主导入时已按同一范围校验（`src-tauri/src/theme/constants.rs`），这里越界或非法时整项丢弃。
 */
import type { ThemeLayout } from "../../../generated/commands";
import {
  CHAT_COLUMN_WIDTH_AUTO,
  CHAT_COLUMN_WIDTH_FILL,
  CHAT_COLUMN_WIDTH_STANDARD,
  CHAT_COLUMN_WIDTH_WIDE,
  type ChatColumnWidthMode,
} from "../../../shared/theme/chatLayout";

export const THEME_COMPOSER_MIN_HEIGHT_VAR = "--theme-composer-min-height";
export const THEME_BUBBLE_MAX_WIDTH_VAR = "--theme-bubble-max-width";

const SIDEBAR_WIDTH_RANGE = [200, 360] as const;
const COMPOSER_MIN_HEIGHT_RANGE = [40, 72] as const;
const BUBBLE_MAX_WIDTH_RANGE = [60, 100] as const;

/** 主题能指定的对话区宽度档位；自定义像素宽度只属于用户，主题不能设。 */
const THEME_CHAT_COLUMNS: readonly ChatColumnWidthMode[] = [
  CHAT_COLUMN_WIDTH_AUTO,
  CHAT_COLUMN_WIDTH_STANDARD,
  CHAT_COLUMN_WIDTH_WIDE,
  CHAT_COLUMN_WIDTH_FILL,
];

export interface ThemeLayoutMetrics {
  /** 展开的侧栏宽度（px）；主题没给时为 null，用默认 280。 */
  sidebarWidth: number | null;
  /** 对话区宽度档位；主题没给时为 null，用用户设置。 */
  chatColumn: ChatColumnWidthMode | null;
}

export const EMPTY_THEME_LAYOUT_METRICS: ThemeLayoutMetrics = {
  sidebarWidth: null,
  chatColumn: null,
};

function inRange(value: unknown, [min, max]: readonly [number, number]): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return Math.round(value * 100) / 100;
}

export function normalizeThemeLayoutMetrics(
  layout: ThemeLayout | null | undefined,
): ThemeLayoutMetrics {
  if (!layout) return EMPTY_THEME_LAYOUT_METRICS;
  const sidebar = inRange(layout.sidebarWidth, SIDEBAR_WIDTH_RANGE);
  const column = THEME_CHAT_COLUMNS.find((mode) => mode === layout.chatColumn) ?? null;
  return { sidebarWidth: sidebar === null ? null : Math.round(sidebar), chatColumn: column };
}

/** `:root` 级尺寸变量；主题没给任何尺寸时为空串。 */
export function buildThemeLayoutCss(layout: ThemeLayout | null | undefined): string {
  if (!layout) return "";
  const declarations: string[] = [];
  const composer = inRange(layout.composerMinHeight, COMPOSER_MIN_HEIGHT_RANGE);
  if (composer !== null) declarations.push(`  ${THEME_COMPOSER_MIN_HEIGHT_VAR}: ${composer}px;`);
  const bubble = inRange(layout.bubbleMaxWidth, BUBBLE_MAX_WIDTH_RANGE);
  if (bubble !== null) declarations.push(`  ${THEME_BUBBLE_MAX_WIDTH_VAR}: ${bubble}%;`);
  if (declarations.length === 0) return "";
  return `:root {\n${declarations.join("\n")}\n}\n`;
}

export function sameThemeLayoutMetrics(a: ThemeLayoutMetrics, b: ThemeLayoutMetrics): boolean {
  return a.sidebarWidth === b.sidebarWidth && a.chatColumn === b.chatColumn;
}
