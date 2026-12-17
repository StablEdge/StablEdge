import { useEffect, useRef, type RefObject } from "react";
import { requestFocusDiskSync } from "../../../features/editor/disk-sync/focusDiskSync";

/** 合并一次失焦/聚焦的来回弹跳（关闭原生 webview 后主窗口焦点会抖一下）。 */
const FOCUS_REFRESH_DEBOUNCE_MS = 400;

function isShown(el: HTMLElement | null): boolean {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 窗口重新聚焦后刷新文件树，覆盖面板外部（资源管理器 / 其它程序）的改动。
 *
 * 防抖合并连续的聚焦事件；面板不可见（文件区隐藏但保持挂载）时不刷新，只记一笔，
 * 等它再次显示时补一次。已打开的编辑器标签与预览不受面板显隐影响，聚焦后按 stat 核对；
 * 来回切窗口时按最小间隔节流、不重叠（见 `requestFocusDiskSync`）。
 */
export function useFocusRefresh(panelRef: RefObject<HTMLElement | null>, refresh: () => void) {
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    let timer: number | undefined;
    let pending = false;
    const flush = () => {
      timer = undefined;
      pending = !isShown(panelRef.current);
      if (!pending) refreshRef.current();
    };
    const onFocusSettled = () => {
      requestFocusDiskSync();
      flush();
    };
    const onFocus = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onFocusSettled, FOCUS_REFRESH_DEBOUNCE_MS);
    };
    window.addEventListener("focus", onFocus);
    const el = panelRef.current;
    const observer =
      el && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (pending && isShown(el)) flush();
          })
        : null;
    if (el) observer?.observe(el);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [panelRef]);
}
