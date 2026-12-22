/**
 * Word 的 Ctrl+滚轮 / 触控板捏合缩放（11-23 ⑦）。原来只有工具条按钮，Ctrl+滚轮会落到整个应用的缩放上。
 * - 监听挂在 Word 的滚动容器上，passive: false，只在 ctrlKey 时 preventDefault：全局 useAppZoomShortcuts
 *   见到 defaultPrevented 就让出；不按 Ctrl 的滚动照常滚页面。
 * - 以指针为中心：算好新的滚动位置先存着，新 zoom 提交后（layout effect，页面尺寸已按新比例）再滚过去。
 * - 滚动容器在文档解析完、有内容时才挂上，空文档时没有：每次渲染后核对容器，换了就卸旧挂新
 *   （同 Excel useXlsxZoom 的做法）。
 * - macOS：⌘+滚轮同样缩放文档（isZoomWheel），并给滚动容器标 data-app-zoom="wheel"：
 *   只让出滚轮，⌘= / ⌘- / ⌘0 仍缩放整个应用（Word 没有键盘缩放）。Windows 口径不变。
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { APP_ZOOM_OWNER } from "../../../shared/appZoomOwner";
import { claimLocalZoomOnMac, isZoomWheel } from "../../../shared/localZoomInput";
import { accumulateDocxWheel, anchoredDocxScroll, stepDocxZoom } from "./docxWheelZoom";

type BoundRoot = { root: HTMLElement; detach: () => void };
type PendingScroll = { left: number; top: number };

export function useDocxWheelZoom(
  scrollRootRef: RefObject<HTMLElement | null>,
  zoom: number,
  setZoom: Dispatch<SetStateAction<number>>,
): void {
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const setZoomRef = useRef(setZoom);
  setZoomRef.current = setZoom;
  const wheelPendingRef = useRef(0);
  const pendingScrollRef = useRef<PendingScroll | null>(null);
  const boundRef = useRef<BoundRoot | null>(null);

  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    pendingScrollRef.current = null;
    const root = scrollRootRef.current;
    if (!pending || !root) return;
    root.scrollLeft = pending.left;
    root.scrollTop = pending.top;
  }, [scrollRootRef, zoom]);

  // 不带依赖：每次提交后核对滚动容器，没变不动，变了（含有↔无）就卸旧挂新。
  useEffect(() => {
    const root = scrollRootRef.current;
    if (boundRef.current?.root === root) return;
    boundRef.current?.detach();
    boundRef.current = root ? { root, detach: bindWheel(root) } : null;
  });
  useEffect(
    () => () => {
      boundRef.current?.detach();
      boundRef.current = null;
    },
    [],
  );

  function bindWheel(root: HTMLElement): () => void {
    const onWheel = (e: WheelEvent) => {
      if (!isZoomWheel(e)) return;
      e.preventDefault();
      const { steps, pending } = accumulateDocxWheel(
        wheelPendingRef.current,
        e.deltaY,
        e.deltaMode,
      );
      wheelPendingRef.current = pending;
      if (steps === 0) return;
      const oldZoom = zoomRef.current;
      const newZoom = stepDocxZoom(oldZoom, steps);
      if (newZoom === oldZoom) return;
      const box = root.getBoundingClientRect();
      pendingScrollRef.current = anchoredDocxScroll({
        oldZoom,
        newZoom,
        scrollLeft: root.scrollLeft,
        scrollTop: root.scrollTop,
        pointerX: e.clientX - box.left,
        pointerY: e.clientY - box.top,
      });
      zoomRef.current = newZoom;
      setZoomRef.current(newZoom);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    const release = claimLocalZoomOnMac(root, APP_ZOOM_OWNER.WHEEL);
    return () => {
      root.removeEventListener("wheel", onWheel);
      release();
    };
  }
}
