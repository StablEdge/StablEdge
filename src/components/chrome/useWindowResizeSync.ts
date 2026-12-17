import { useEffect } from "react";
import { invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { WINDOW_RESIZE_SETTLE_MS, WINDOW_RESIZING_CLASS } from "./constants";

/**
 * 窗口唯一的 resize 监听：缩放期间给 `<html>` 挂降载 class，停下 150ms 后撤掉；
 * `onMaximized` 存在时再按帧回查一次最大化状态。
 *
 * 之前标题栏和 AppLayout 各挂一个监听、各打一次 `WINDOW_IS_MAXIMIZED`，缩放时 IPC 翻倍；
 * 系统贴边最大化、拖标题栏退出最大化都不经过按钮，只能跟着尺寸变化回查。
 */
export function useWindowResizeSync(onMaximized?: (maximized: boolean) => void): void {
  useEffect(() => {
    const root = document.documentElement;
    let disposed = false;
    let frame = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const syncMaximized = () => {
      frame = 0;
      if (!onMaximized) return;
      void invokeCommand<boolean>(CMD.WINDOW_IS_MAXIMIZED)
        .then((next) => {
          if (!disposed) onMaximized(next);
        })
        .catch(() => {});
    };

    const onResize = () => {
      root.classList.add(WINDOW_RESIZING_CLASS);
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        root.classList.remove(WINDOW_RESIZING_CLASS);
      }, WINDOW_RESIZE_SETTLE_MS);
      if (onMaximized && !frame) frame = requestAnimationFrame(syncMaximized);
    };

    syncMaximized();
    window.addEventListener("resize", onResize);
    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      if (settleTimer) clearTimeout(settleTimer);
      root.classList.remove(WINDOW_RESIZING_CLASS);
      window.removeEventListener("resize", onResize);
    };
  }, [onMaximized]);
}
