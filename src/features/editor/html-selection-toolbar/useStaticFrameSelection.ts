/**
 * 静态 frame（同源、不跑脚本）的文字选区：宿主在 iframe 文档上挂监听，松开鼠标或用键盘改完选区后
 * 读一次 `getSelection()`。监听器的回调在宿主里执行，页面本身仍然不能跑脚本，沙箱不放宽。
 *
 * 在 iframe 里按下指针、滚动、换文档（load）都会清空：浮条随之收起。
 */
import { useEffect, useState, type RefObject } from "react";
import { frameDocument } from "../html-annotations/useFrameTracking";
import { HTML_SELECTION_KEYS, HTML_SELECTION_PRIMARY_BUTTON } from "./constants";
import { staticFrameSnapshot, type HtmlSelectionSnapshot } from "./frameSelection";

export function useStaticFrameSelection(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  enabled: boolean,
): HtmlSelectionSnapshot | null {
  const [snapshot, setSnapshot] = useState<HtmlSelectionSnapshot | null>(null);

  useEffect(() => {
    setSnapshot(null);
    const iframe = iframeRef.current;
    if (!iframe || !enabled) return;
    let doc: Document | null = null;
    let timer: number | null = null;
    const clearTimer = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    // 等浏览器把这次按键 / 松手落到选区上再读。
    const read = () => {
      clearTimer();
      timer = window.setTimeout(() => setSnapshot(staticFrameSnapshot(iframe)), 0);
    };
    const clear = () => {
      clearTimer();
      setSnapshot(null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button === HTML_SELECTION_PRIMARY_BUTTON) read();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (HTML_SELECTION_KEYS.has(event.key) || event.ctrlKey || event.metaKey) read();
    };
    const detach = () => {
      doc?.removeEventListener("pointerdown", clear, true);
      doc?.removeEventListener("pointerup", onPointerUp, true);
      doc?.removeEventListener("keyup", onKeyUp, true);
      doc?.removeEventListener("scroll", clear, true);
      doc = null;
    };
    const attach = () => {
      detach();
      doc = frameDocument(iframe);
      doc?.addEventListener("pointerdown", clear, true);
      doc?.addEventListener("pointerup", onPointerUp, true);
      doc?.addEventListener("keyup", onKeyUp, true);
      doc?.addEventListener("scroll", clear, true);
    };
    const onLoad = () => {
      clear();
      attach();
    };
    attach();
    iframe.addEventListener("load", onLoad);
    return () => {
      clearTimer();
      detach();
      iframe.removeEventListener("load", onLoad);
    };
  }, [iframeRef, enabled]);

  return snapshot;
}
