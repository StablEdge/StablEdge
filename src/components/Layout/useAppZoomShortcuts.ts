/**
 * 主界面缩放快捷键（ISSUE-0075）：Ctrl/⌘+滚轮、Ctrl/⌘+= / Ctrl/⌘+- / Ctrl/⌘+0。
 *
 * 复用设置里现成的「界面字号」档（`themeStore.fontSize`：根字号 px，界面按 rem 整体缩放），
 * 持久化沿用 `theme-storage`，不另开存储键；设置页的字号选项随之同步。
 *
 * 不接管的场景：
 * - 内嵌浏览器：原生子 WebView 的输入到不了主 WebView，页内由宿主注入的用户缩放脚本处理；
 * - 已被别人处理的事件（`defaultPrevented`，如 PPTX 画布的原生滚轮监听）；
 * - 自带缩放的组件：见 `shared/appZoomOwner`（媒体查看器整体让出、图片画布区域内让出）。
 */
import { useEffect } from "react";
import { APP_ZOOM_ATTR, APP_ZOOM_OWNER } from "../../shared/appZoomOwner";
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZE_OPTIONS,
  useThemeStore,
  type FontSizeKey,
} from "../../stores/themeStore";

/** 缩放档位：即界面字号档，从小到大。 */
export const APP_ZOOM_STEPS: readonly FontSizeKey[] = FONT_SIZE_OPTIONS.map((option) => option.key);
/** 缩放下限 / 上限：字号档的两端。 */
export const APP_ZOOM_MIN: FontSizeKey = APP_ZOOM_STEPS[0];
export const APP_ZOOM_MAX: FontSizeKey = APP_ZOOM_STEPS[APP_ZOOM_STEPS.length - 1];
/** 每次快捷键 / 每满一档滚轮移动的档数。 */
export const APP_ZOOM_STEP = 1;
/** 累计多少像素的 Ctrl+滚轮算一档：鼠标一格约 100px，触控板捏合是小增量连发。 */
export const APP_ZOOM_WHEEL_PX = 100;

/** `deltaMode` 为行 / 页时换算成像素的系数。 */
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 800;
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

/** 放大 1、缩小 -1、复位 0。 */
export type AppZoomAction = 1 | -1 | 0;

/** 从当前档按方向移动 `APP_ZOOM_STEP` 档，夹在上下限内。 */
export function stepAppZoom(current: FontSizeKey, direction: 1 | -1): FontSizeKey {
  const index = APP_ZOOM_STEPS.indexOf(current);
  const from = index < 0 ? APP_ZOOM_STEPS.indexOf(DEFAULT_FONT_SIZE) : index;
  const max = APP_ZOOM_STEPS.length - 1;
  return APP_ZOOM_STEPS[Math.min(max, Math.max(0, from + direction * APP_ZOOM_STEP))];
}

/** 按键 → 缩放动作；不是缩放快捷键返回 null。 */
export function appZoomKeyAction(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "key">,
): AppZoomAction | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  if (event.key === "=" || event.key === "+") return 1;
  if (event.key === "-" || event.key === "_") return -1;
  if (event.key === "0") return 0;
  return null;
}

/** 只让出滚轮、不让出按键的标记（见 `shared/appZoomOwner` 的 `wheel`）。 */
const KEY_OWNER_SELECTOR = `[${APP_ZOOM_ATTR}]:not([${APP_ZOOM_ATTR}="${APP_ZOOM_OWNER.WHEEL}"])`;

/** 本次事件是否应让给别的组件。 */
function yieldsToOwner(event: Event): boolean {
  if (event.defaultPrevented) return true;
  if (document.querySelector(`[${APP_ZOOM_ATTR}="${APP_ZOOM_OWNER.MODAL}"]`)) return true;
  const target = event.target;
  const selector = event.type === "wheel" ? `[${APP_ZOOM_ATTR}]` : KEY_OWNER_SELECTOR;
  return target instanceof Element && target.closest(selector) !== null;
}

function wheelPixels(event: WheelEvent): number {
  if (event.deltaMode === DOM_DELTA_LINE) return event.deltaY * WHEEL_LINE_PX;
  if (event.deltaMode === DOM_DELTA_PAGE) return event.deltaY * WHEEL_PAGE_PX;
  return event.deltaY;
}

function applyAppZoom(action: AppZoomAction): void {
  const { fontSize, setFontSize } = useThemeStore.getState();
  const next = action === 0 ? DEFAULT_FONT_SIZE : stepAppZoom(fontSize, action);
  if (next !== fontSize) setFontSize(next);
}

/** 在 window 冒泡阶段挂主界面缩放快捷键（组件自己的处理先跑、可 preventDefault 让出）。 */
export function useAppZoomShortcuts(): void {
  useEffect(() => {
    let wheelDelta = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = appZoomKeyAction(event);
      if (action === null || yieldsToOwner(event)) return;
      event.preventDefault();
      applyAppZoom(action);
    };
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || yieldsToOwner(event)) return;
      event.preventDefault();
      wheelDelta += wheelPixels(event);
      const steps = Math.trunc(wheelDelta / APP_ZOOM_WHEEL_PX);
      if (steps === 0) return;
      wheelDelta -= steps * APP_ZOOM_WHEEL_PX;
      // 滚轮向上（deltaY < 0）放大。
      for (let i = 0; i < Math.abs(steps); i += 1) applyAppZoom(steps < 0 ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  }, []);
}
