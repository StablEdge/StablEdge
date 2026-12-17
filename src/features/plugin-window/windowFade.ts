import { useEffect, useSyncExternalStore, type CSSProperties } from "react";
import { logger } from "../../platform/log";
import { revealCurrentPluginWindow } from "../../platform/pluginWindows";
import { prefersReducedMotion } from "../../shared/ui/motion/prefersReducedMotion";
import {
  PLUGIN_WINDOW_FADE_MS,
  PLUGIN_WINDOW_LOG_TAG,
  PLUGIN_WINDOW_READY_TIMEOUT_MS,
} from "./constants";

/**
 * 壳页的淡入 / 淡出（本 JS 环境只有一个插件窗口，状态放模块级）。
 *
 * 宿主隐藏建窗；壳页就绪（插件 `bridge.ready`、bootstrap 失败、页面不可用或崩溃）或
 * 等满 {@link PLUGIN_WINDOW_READY_TIMEOUT_MS} 后调 `plugin_window_reveal` 显示原生窗口，
 * 下一帧把内容从透明过渡到不透明。用户关闭与插件自己关闭先淡出再关；宿主强制关闭
 * （撤权 / 停用 / 卸载）直接销毁窗口，不经过这里。减少动态效果时不做过渡。
 */
export const PLUGIN_WINDOW_FADE_PHASE = {
  HIDDEN: "hidden",
  SHOWN: "shown",
  CLOSING: "closing",
} as const;
export type PluginWindowFadePhase =
  (typeof PLUGIN_WINDOW_FADE_PHASE)[keyof typeof PLUGIN_WINDOW_FADE_PHASE];

const FADE_EASING = "ease-out";
const NO_TRANSITION = "none";
const OPAQUE = 1;
const INVISIBLE = 0;

let phase: PluginWindowFadePhase = PLUGIN_WINDOW_FADE_PHASE.HIDDEN;
let revealRequested = false;
const listeners = new Set<() => void>();

function setPhase(next: PluginWindowFadePhase): void {
  if (phase === next) return;
  phase = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fadeDurationMs(): number {
  return prefersReducedMotion() ? 0 : PLUGIN_WINDOW_FADE_MS;
}

/** 显示原生窗口并淡入；只生效一次。宿主调用失败也照常淡入（宿主有超时兜底显示）。 */
export function revealPluginWindow(): void {
  if (revealRequested) return;
  revealRequested = true;
  void revealCurrentPluginWindow()
    .catch((error: unknown) => {
      logger.warn(`${PLUGIN_WINDOW_LOG_TAG} reveal failed`, { error: String(error) });
    })
    .then(() => {
      // 等窗口真正可见后的下一帧再改不透明度，过渡才看得见。
      requestAnimationFrame(() => {
        if (phase === PLUGIN_WINDOW_FADE_PHASE.HIDDEN) setPhase(PLUGIN_WINDOW_FADE_PHASE.SHOWN);
      });
    });
}

/** 先淡出再关闭；关闭失败时恢复显示并把错误抛给调用方。 */
export async function closeWithFade(close: () => Promise<void>): Promise<void> {
  setPhase(PLUGIN_WINDOW_FADE_PHASE.CLOSING);
  await delay(fadeDurationMs());
  try {
    await close();
  } catch (error) {
    setPhase(PLUGIN_WINDOW_FADE_PHASE.SHOWN);
    throw error;
  }
}

export function usePluginWindowFadePhase(): PluginWindowFadePhase {
  return useSyncExternalStore(subscribe, () => phase);
}

export function pluginWindowFadeStyle(current: PluginWindowFadePhase): CSSProperties {
  return {
    opacity: current === PLUGIN_WINDOW_FADE_PHASE.SHOWN ? OPAQUE : INVISIBLE,
    transition: prefersReducedMotion()
      ? NO_TRANSITION
      : `opacity ${PLUGIN_WINDOW_FADE_MS}ms ${FADE_EASING}`,
  };
}

/** `ready` 变真时显示；挂载起等满就绪上限也显示（插件从不调 `ready()`）。 */
export function usePluginWindowReveal(ready: boolean): void {
  useEffect(() => {
    const timer = setTimeout(revealPluginWindow, PLUGIN_WINDOW_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (ready) revealPluginWindow();
  }, [ready]);
}

/** 只给单测用：每个用例从隐藏态开始。 */
export function resetPluginWindowFade(): void {
  phase = PLUGIN_WINDOW_FADE_PHASE.HIDDEN;
  revealRequested = false;
}
