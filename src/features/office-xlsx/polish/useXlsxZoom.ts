/**
 * Excel 网格缩放（批 4）：Ctrl+滚轮 / 触控板捏合、Ctrl+Alt+= / Ctrl+Alt+-，以指针（键盘时以可视区中心）为中心。
 * 比例按文件只记本机（zoomMemory，定版 Q2）。监听挂在网格根元素上（XlsxGridApi.rootElement，A.8「11-19 16:2x」）：
 * - wheel 用 passive: false，只在 ctrlKey 时 preventDefault，其余滚动交给网格；
 * - keydown 只认上面两个组合，其余一律不碰（原生监听先于批 2 的 editKeymap 触发，不能吞别的键）。
 * macOS（保护清单：Office ⌘ 适配）：⌘+滚轮也缩放表格；焦点在网格里时 ⌘= / ⌘- 缩放、⌘0 回到 100%（同 Mac 版
 * Excel 的习惯，也和全局「⌘= 缩放整个应用」是同一组键），⌃⌥= / ⌃⌥- 照旧可用；根元素标 data-app-zoom="local"，
 * 全局缩放在网格内让路。Windows 口径不变（只认 Ctrl+滚轮与 Ctrl+Alt+= / -）。
 * 滚动补偿：算好逻辑像素的新滚动位置先存着，zoom prop 生效的那次提交里（layout effect）调 api.scrollTo，
 * 批 1 保证它和新 zoom 在同一帧生效。
 * 挂监听（11-23 ⑧）：gridApiRef 是网格在自己的 effect 里填的，改它不会触发本 hook 的 effect。原来只在
 * sheetId 变时重取根元素：网格比这次 effect 晚挂上（取到 null 就再不试），或网格被重新挂载换了根元素
 * （如 readOnly 切换时 XlsxCanvasEditFrame 换了包裹结构），监听就丢了或留在已卸下的元素上，Ctrl+滚轮落到
 * 整个应用的缩放。现在每次渲染后核对根元素，换了就重挂（网格重挂必然伴随本 hook 所在组件的渲染，
 * 子组件 effect 又先于父组件执行，核对时已是新 api）；事件里一律现读 gridApiRef，不用挂监听时的旧 api。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { isMacOS } from "../../../platform/os";
import { APP_ZOOM_OWNER } from "../../../shared/appZoomOwner";
import { claimLocalZoomOnMac, isZoomWheel } from "../../../shared/localZoomInput";
import type { XlsxGridApi } from "../ui/gridTypes";
import { XLSX_ZOOM_DEFAULT, XLSX_ZOOM_IN_KEY_CODES, XLSX_ZOOM_OUT_KEY_CODES } from "./constants";
import { loadZoom, saveZoom } from "./zoomMemory";
import {
  accumulateWheel,
  anchoredLogicalScroll,
  clampZoom,
  stepZoom,
  stepZoomBy,
  type XlsxZoomDirection,
} from "./zoomSteps";

const HALF = 2;

/** 指针相对可滚动区左上角的 CSS 像素；不传时用可滚动区中心。 */
export type XlsxZoomPivot = { x: number; y: number };

export type XlsxZoomControl = {
  zoom: number;
  /** 缩放控件（状态栏缩放条、恢复 100%）用；不传 pivot 时以可视区中心为准。 */
  setZoom(next: number, pivot?: XlsxZoomPivot): void;
};

type PendingScroll = { left: number; top: number };
/** 当前挂着监听的根元素和卸掉它的函数。 */
type BoundRoot = { root: HTMLElement; detach: () => void };

function centerPivot(root: HTMLElement, api: XlsxGridApi): XlsxZoomPivot {
  const origin = api.bodyOrigin();
  return {
    x: Math.max(0, root.clientWidth - origin.x) / HALF,
    y: Math.max(0, root.clientHeight - origin.y) / HALF,
  };
}

function pointerPivot(root: HTMLElement, api: XlsxGridApi, e: MouseEvent): XlsxZoomPivot {
  const box = root.getBoundingClientRect();
  const origin = api.bodyOrigin();
  return {
    x: Math.max(0, e.clientX - box.left - origin.x),
    y: Math.max(0, e.clientY - box.top - origin.y),
  };
}

type ZoomKeyEvent = Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code"> &
  Partial<Pick<KeyboardEvent, "key">>;

/** macOS 的 ⌘=/⌘-/⌘0：和全局 appZoomKeyAction 同口径（按 key 认，⌘ 或 ⌃、不带 ⌥）。 */
function isMacModZoomKey(e: ZoomKeyEvent, mac: boolean): boolean {
  return mac && (e.metaKey || e.ctrlKey) && !e.altKey;
}

/**
 * Ctrl+Alt+= / Ctrl+Alt+-（不带 Shift、Meta）；macOS 上再认 ⌘= / ⌘-（含 ⌘+ 即 ⇧⌘=、⌘_）。
 * 返回方向，不是缩放键返回 0。
 */
export function zoomKeyDirection(e: ZoomKeyEvent, mac: boolean = isMacOS()): XlsxZoomDirection | 0 {
  if (isMacModZoomKey(e, mac)) {
    if (e.key === "=" || e.key === "+") return 1;
    if (e.key === "-" || e.key === "_") return -1;
  }
  if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return 0;
  if (XLSX_ZOOM_IN_KEY_CODES.has(e.code)) return 1;
  if (XLSX_ZOOM_OUT_KEY_CODES.has(e.code)) return -1;
  return 0;
}

/** macOS 的 ⌘0：表格回到 100%（网格里标了本地缩放，全局的「⌘0 复位应用」在这里让路）。Windows 恒为 false。 */
export function isZoomResetKey(e: ZoomKeyEvent, mac: boolean = isMacOS()): boolean {
  return isMacModZoomKey(e, mac) && !e.shiftKey && e.key === "0";
}

export function useXlsxZoom(
  path: string,
  sheetId: string,
  gridApiRef: RefObject<XlsxGridApi | null>,
): XlsxZoomControl {
  const [zoom, setZoomState] = useState(() => loadZoom(path));
  const zoomRef = useRef(zoom);
  const pendingScrollRef = useRef<PendingScroll | null>(null);
  const wheelPendingRef = useRef(0);

  useEffect(() => {
    const restored = loadZoom(path);
    zoomRef.current = restored;
    setZoomState(restored);
  }, [path]);

  const setZoom = useCallback(
    (next: number, pivot?: XlsxZoomPivot) => {
      const api = gridApiRef.current;
      const oldZoom = zoomRef.current;
      const newZoom = clampZoom(next);
      if (newZoom === oldZoom) return;
      const root = api?.rootElement();
      if (api && root) {
        const at = pivot ?? centerPivot(root, api);
        const scroll = api.scrollPosition();
        const target = anchoredLogicalScroll({
          oldZoom,
          newZoom,
          scrollLeft: scroll.left,
          scrollTop: scroll.top,
          pointerX: at.x,
          pointerY: at.y,
        });
        pendingScrollRef.current = { left: target.scrollLeft, top: target.scrollTop };
      }
      zoomRef.current = newZoom;
      setZoomState(newZoom);
      saveZoom(path, newZoom);
    },
    [gridApiRef, path],
  );

  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    pendingScrollRef.current = null;
    if (pending) gridApiRef.current?.scrollTo(pending.left, pending.top);
  }, [gridApiRef, zoom]);

  const setZoomRef = useRef(setZoom);
  setZoomRef.current = setZoom;
  const boundRef = useRef<BoundRoot | null>(null);

  // 换表时丢掉上一张表没攒满一档的滚轮量（根元素换表不变，监听不用重挂）
  useEffect(() => {
    wheelPendingRef.current = 0;
  }, [sheetId]);

  // 不带依赖：每次提交后核对网格根元素，没变不动，变了（含从无到有、从有到无）就卸旧挂新。
  useEffect(() => {
    const root = gridApiRef.current?.rootElement() ?? null;
    if (boundRef.current?.root === root) return;
    boundRef.current?.detach();
    boundRef.current = root ? { root, detach: bindZoomInput(root) } : null;
  });
  useEffect(
    () => () => {
      boundRef.current?.detach();
      boundRef.current = null;
    },
    [],
  );

  function bindZoomInput(root: HTMLElement): () => void {
    const onWheel = (e: WheelEvent) => {
      if (!isZoomWheel(e)) return;
      e.preventDefault();
      const { steps, pending } = accumulateWheel(wheelPendingRef.current, e.deltaY, e.deltaMode);
      wheelPendingRef.current = pending;
      const api = gridApiRef.current;
      if (steps === 0) return;
      const pivot = api ? pointerPivot(root, api, e) : undefined;
      setZoomRef.current(stepZoomBy(zoomRef.current, steps), pivot);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.isComposing && isZoomResetKey(e)) {
        e.preventDefault();
        setZoomRef.current(XLSX_ZOOM_DEFAULT);
        return;
      }
      const dir = zoomKeyDirection(e);
      if (dir === 0 || e.isComposing) return;
      e.preventDefault();
      setZoomRef.current(stepZoom(zoomRef.current, dir));
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("keydown", onKeyDown);
    const release = claimLocalZoomOnMac(root, APP_ZOOM_OWNER.LOCAL);
    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("keydown", onKeyDown);
      release();
    };
  }

  return { zoom, setZoom };
}
