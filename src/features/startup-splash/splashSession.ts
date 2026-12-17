/**
 * 本页面生命周期里用哪种形态：第一次出现加载画面走完整动画，之后（登录后的等待、
 * 换账号后的等待）只淡入标志；减少动态效果时一律直接显示标志。
 * 记在模块里而不是组件里：主壳按账号作用域 key 重新挂载时，不会把「首次」重新算一遍。
 * 整页重载（Ctrl+R、别的窗口换账号后的重载）模块状态会清空，但应用并不是刚启动：
 * 按导航类型 reload 当作「已经播过」，走登录后的形态（用户 11-22）。
 */
import { SPLASH_MODE, type SplashMode } from "./splashConstants";

export { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";

const NAVIGATION_ENTRY_TYPE = "navigation";
const NAVIGATION_RELOAD = "reload";

let introStarted = false;

function isPageReload(): boolean {
  const entries = performance.getEntriesByType?.(NAVIGATION_ENTRY_TYPE) ?? [];
  return entries.some((entry) => (entry as PerformanceNavigationTiming).type === NAVIGATION_RELOAD);
}

/** 只读，不记账：StrictMode 下 state 初始化会跑两遍，记账放在挂载后的 markSplashIntroStarted。 */
export function resolveSplashMode(reduced: boolean): SplashMode {
  if (reduced) return SPLASH_MODE.REDUCED;
  return introStarted || isPageReload() ? SPLASH_MODE.STATIC : SPLASH_MODE.FULL;
}

export function markSplashIntroStarted(): void {
  introStarted = true;
}

export function resetSplashSessionForTest(): void {
  introStarted = false;
}
