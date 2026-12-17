import type { BrowserTabBounds } from "../../stores/browserTabManager";
import {
  BROWSER_BOUNDS_EPSILON_PX,
  BROWSER_FIT_MIN_ZOOM,
  BROWSER_FIT_REFERENCE_WIDTH_PX,
} from "./constants";

/**
 * 把容器在视口中的几何换算为主窗口**物理像素** bounds（viewport 原点 = 窗口
 * 内容原点）。
 *
 * 必须用本 WebView 自己的 `devicePixelRatio` 在测量处换算：CSS 像素 × DPR
 * 恰是容器的真实物理位置。此前由宿主拿 winit `scale_factor()` 二次换算，
 * 部分设备（系统文本缩放 / 混合 DPI 多屏 / WebView2 缩放策略）两个比例源
 * 不一致，导致内嵌浏览器与编辑器卡片大面积错位。DPR 变化（拖到另一块屏）
 * 时乘积随之变化，rAF 跟踪会自动重新对位。
 */
export function rectToBounds(el: HTMLElement): BrowserTabBounds {
  const r = el.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  // 原生子 WebView 不继承 DOM 祖先的 overflow 裁剪。窗口缩放/分栏动画期间容器
  // 短暂越过视口时，必须先与主 WebView viewport 求交，否则原生表面会画到窗口外。
  const left = Math.max(0, Math.min(window.innerWidth, r.left));
  const top = Math.max(0, Math.min(window.innerHeight, r.top));
  const right = Math.max(left, Math.min(window.innerWidth, r.right));
  const bottom = Math.max(top, Math.min(window.innerHeight, r.bottom));
  return {
    x: left * dpr,
    y: top * dpr,
    width: (right - left) * dpr,
    height: (bottom - top) * dpr,
  };
}

/**
 * fit-to-width：按分栏 CSS 宽度算页面缩放因子。窄于参考宽度时等比缩小（让
 * 定宽/桌面版网页整页可见），够宽保持 1.0、绝不放大；并以 `BROWSER_FIT_MIN_ZOOM`
 * 兜底下界避免缩得过小。子视图 `zoom=z` 时 CSS 视口宽 ≈ 分栏CSS宽/z，故
 * `z = 分栏CSS宽 / 参考宽` 恰好让参考宽设计的页面铺满分栏。
 */
export function computeFitZoom(cssWidth: number): number {
  if (!(cssWidth > 0)) return 1;
  const z = cssWidth / BROWSER_FIT_REFERENCE_WIDTH_PX;
  return Math.min(1, Math.max(BROWSER_FIT_MIN_ZOOM, z));
}

/** 两组 bounds 在亚像素阈值内视为一致（避免抖动导致无意义的 IPC）。 */
export function sameBounds(a: BrowserTabBounds, b: BrowserTabBounds): boolean {
  const e = BROWSER_BOUNDS_EPSILON_PX;
  return (
    Math.abs(a.x - b.x) < e &&
    Math.abs(a.y - b.y) < e &&
    Math.abs(a.width - b.width) < e &&
    Math.abs(a.height - b.height) < e
  );
}
