/**
 * 查看器键位：← / → 切换（视频不切换）、Esc 关闭、Ctrl/⌘ + 0 适应窗口。
 * 焦点在输入控件上时不拦截（方案 §4）。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { MEDIA_VIEWER_KEY } from "./mediaViewerConstants";

export interface MediaViewerKeyHandlers {
  enabled: boolean;
  /** 当前是视频：方向键交给原生播放器（快进 / 快退）。 */
  isVideo: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onFit: () => void;
}

const EDITABLE_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return EDITABLE_TAGS.has(target.tagName) || target.isContentEditable;
}

export function useMediaViewerKeys(handlers: MediaViewerKeyHandlers): void {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const { enabled } = handlers;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (event.key === MEDIA_VIEWER_KEY.CLOSE) {
        event.preventDefault();
        current.onClose();
        return;
      }
      if (isEditableTarget(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key === MEDIA_VIEWER_KEY.FIT) {
        event.preventDefault();
        current.onFit();
        return;
      }
      if (current.isVideo || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === MEDIA_VIEWER_KEY.PREV) {
        event.preventDefault();
        current.onPrev();
      } else if (event.key === MEDIA_VIEWER_KEY.NEXT) {
        event.preventDefault();
        current.onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
