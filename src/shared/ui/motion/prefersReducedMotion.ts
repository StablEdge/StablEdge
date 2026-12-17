/**
 * 「要不要停动效」的唯一来源（Q-286-4）。
 *
 * 系统状态只看 WebView 的 matchMedia：WebView2 在 Windows 上读的就是
 * SPI_GETCLIENTAREAANIMATION，系统改了会触发 change；另在窗口重新拿到焦点时补读一次。
 * 用户选「始终开启」时 themeStore 在 `<html>` 上挂 MOTION_FORCED_ATTR，这里只读属性、不碰 store。
 * 没有 matchMedia 的环境（jsdom）按系统没关动画处理。
 */
import { useSyncExternalStore } from "react";
import { MOTION_FORCED_ATTR, MOTION_RECHECK_EVENTS, REDUCED_MOTION_QUERY } from "./constants";

function reducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(REDUCED_MOTION_QUERY) ?? null;
}

function rootElement(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.documentElement;
}

/** 系统是否关了动画（不看用户设置）：提示条和设置页的「系统当前状态」用。 */
export function systemPrefersReducedMotion(): boolean {
  return !!reducedMotionQuery()?.matches;
}

/** 用户是否选了「动效：始终开启」（读 `<html>` 上的属性）。 */
export function motionForced(): boolean {
  return !!rootElement()?.hasAttribute(MOTION_FORCED_ATTR);
}

/** 是否该停动效：系统关了动画，并且用户没选「始终开启」。 */
export function prefersReducedMotion(): boolean {
  return systemPrefersReducedMotion() && !motionForced();
}

/** 订阅系统设置与「始终开启」属性的变化；返回取消函数。 */
export function subscribeReducedMotion(listener: () => void): () => void {
  const cleanups: Array<() => void> = [];
  const query = reducedMotionQuery();
  if (query && typeof query.addEventListener === "function") {
    query.addEventListener("change", listener);
    cleanups.push(() => query.removeEventListener("change", listener));
  }
  if (typeof window !== "undefined") {
    for (const name of MOTION_RECHECK_EVENTS) {
      const target: EventTarget = name === "visibilitychange" ? document : window;
      target.addEventListener(name, listener);
      cleanups.push(() => target.removeEventListener(name, listener));
    }
  }
  const root = rootElement();
  if (root && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(listener);
    observer.observe(root, { attributes: true, attributeFilter: [MOTION_FORCED_ATTR] });
    cleanups.push(() => observer.disconnect());
  }
  return () => cleanups.forEach((cleanup) => cleanup());
}

const serverSnapshot = () => false;

/** React 用：是否该停动效，系统设置或「始终开启」变了就重渲。 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, serverSnapshot);
}

/** React 用：系统是否关了动画（不看用户设置）。 */
export function useSystemReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, systemPrefersReducedMotion, serverSnapshot);
}
