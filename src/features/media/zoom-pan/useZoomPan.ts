import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import { isMacOS } from "../../../platform/os";
import { useNativeWheel } from "./useNativeWheel";
import { usePointerPan, type PointerPanHandlers } from "./usePointerPan";
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  ZOOM_BUTTON_FACTOR,
  anchorRatio,
  clampZoom,
  computeFittedSize,
  fitScale,
  innerViewportSize,
  isPannable,
  maxZoomForFit,
  nextMacWheelZoom,
  nextWheelZoom,
  normalizeRotation,
  resolveWheelAction,
  type FittedSize,
  type Size,
} from "./zoomPanMath";

interface PendingZoomAnchor {
  clientX: number;
  clientY: number;
  imageRatioX: number;
  imageRatioY: number;
}

const EMPTY_SIZE: Size = { width: 0, height: 0 };
const HALF = 2;

/** WebKit 的触控板捏合事件（`gesturestart/change/end`，非标准，DOM 类型库里没有；macOS §45）。 */
interface WebKitGestureEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}
const GESTURE_EVENTS = ["gesturestart", "gesturechange", "gestureend"] as const;
const NON_PASSIVE: AddEventListenerOptions = { passive: false };

/** 已经解码完的图片直接读原图尺寸；还没加载完（或加载失败）时为空，等 load 再量。 */
function decodedSize(image: HTMLImageElement | null): Size {
  if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return EMPTY_SIZE;
  return { width: image.naturalWidth, height: image.naturalHeight };
}

export interface ZoomPanState {
  frameRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  imageRef: React.RefObject<HTMLImageElement | null>;
  zoom: number;
  rotation: number;
  panning: boolean;
  /** 图片超出视口，左键可以拖动平移。 */
  pannable: boolean;
  /** 原图尺寸；图片加载前为 0。 */
  naturalSize: Size;
  viewportSize: Size;
  fittedSize: FittedSize | null;
  /** 放大上限：随原图与视口变化，保证能放到原图 `MAX_NATURAL_ZOOM_SCALE` 倍。 */
  maxZoom: number;
  /** 绑到滚动视口上的拖动平移事件；滚轮由 hook 自己原生挂在 `frameRef` 上。 */
  viewportHandlers: PointerPanHandlers;
  onImageLoad: (event: SyntheticEvent<HTMLImageElement>) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  rotateBy: (delta: number) => void;
  /** 回到适应窗口（缩放 100%、居中，保留旋转）。 */
  fitToWindow: () => void;
}

/**
 * 图片缩放 / 旋转 / 平移：滚轮（带不带 Ctrl/Cmd 都一样）以光标为锚点缩放，
 * 横向滑动与 Shift + 滚轮横向平移；放大超出视口后左键拖动平移，中键随时拖动平移。
 * 画布上的滚轮一律不外传：外层容器、对话区不跟着滚，应用整体缩放也收不到。
 * `resetKey` 变化（换图）时回到初始状态。
 */
export function useZoomPan(resetKey: string): ZoomPanState {
  const mac = isMacOS();
  const frameRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const zoomRef = useRef(DEFAULT_ZOOM);
  const pendingAnchorRef = useRef<PendingZoomAnchor | null>(null);
  const pendingRecenterRef = useRef(false);
  const maxZoomRef = useRef(MAX_ZOOM);
  /** macOS：捏合手势进行中，同时到来的 Ctrl+滚轮不再重复缩放。 */
  const gestureRef = useRef(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [rotation, setRotation] = useState(0);
  const [naturalSize, setNaturalSize] = useState<Size>(EMPTY_SIZE);
  const [viewportSize, setViewportSize] = useState<Size>(EMPTY_SIZE);
  // 「适应窗口」时缩放可能已经是 100%，光改 zoom 不会触发校正；靠这个计数保证每次都居中（0088）。
  const [recenterTick, setRecenterTick] = useState(0);

  useEffect(() => {
    zoomRef.current = DEFAULT_ZOOM;
    pendingAnchorRef.current = null;
    pendingRecenterRef.current = false;
    setZoom(DEFAULT_ZOOM);
    setRotation(0);
    // 缓存里已解码的图，load 可能先于这个 effect 触发，之后不会再有 load；直接清零会把刚量到的
    // 原图尺寸抹掉，图片按原尺寸铺开、缩放只改百分比。已加载完就直接读。
    setNaturalSize(decodedSize(imageRef.current));
  }, [resetKey]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    // 必须测量不受内层滚动条影响的固定 frame。若观察 viewport.clientWidth，
    // 滚动条出现会让 fit 变小并消失，随后 fit 又变大，形成无限缩放振荡。
    const update = (box?: Size) =>
      setViewportSize(
        innerViewportSize(box ?? { width: frame.clientWidth, height: frame.clientHeight }),
      );
    update();
    // macOS（§45）：clientWidth/Height 是取整后的，分栏宽高带小数时会大出不到 1px，刚好适应窗口的图
    // 也会溢出、出现滚动条；改用 ResizeObserver 给的未取整尺寸向下取整。
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            const border = mac ? entries[0]?.borderBoxSize?.[0] : undefined;
            update(
              border
                ? { width: Math.floor(border.inlineSize), height: Math.floor(border.blockSize) }
                : undefined,
            );
          });
    observer?.observe(frame);
    const onResize = () => update();
    const listenResize = !(mac && observer);
    if (listenResize) window.addEventListener("resize", onResize);
    return () => {
      observer?.disconnect();
      if (listenResize) window.removeEventListener("resize", onResize);
    };
  }, [mac]);

  const fittedSize = useMemo(
    () => computeFittedSize(naturalSize, viewportSize, rotation, zoom),
    [naturalSize, rotation, viewportSize, zoom],
  );
  const maxZoom = useMemo(
    () => maxZoomForFit(fitScale(naturalSize, viewportSize, rotation)),
    [naturalSize, rotation, viewportSize],
  );
  maxZoomRef.current = maxZoom;
  const pannable = isPannable(fittedSize, viewportSize);
  const pan = usePointerPan(resetKey, pannable);

  // 尺寸提交后、浏览器绘制前立即校正滚动位置，避免留下一帧"新尺寸 + 旧位置"造成闪烁。
  // 以图片内部坐标为锚点，不受 flex 居中及图片刚跨过 overflow 阈值时的空白偏移影响。
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (pendingRecenterRef.current && viewport) {
      viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / HALF);
      viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / HALF);
      pendingRecenterRef.current = false;
      pendingAnchorRef.current = null;
      return;
    }
    if (!anchor || !viewport || !image) return;
    const imageRect = image.getBoundingClientRect();
    viewport.scrollLeft += imageRect.left + imageRect.width * anchor.imageRatioX - anchor.clientX;
    viewport.scrollTop += imageRect.top + imageRect.height * anchor.imageRatioY - anchor.clientY;
    pendingAnchorRef.current = null;
  }, [rotation, zoom, recenterTick]);

  const setAnchoredZoom = useCallback((nextZoom: number, clientX: number, clientY: number) => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    const clampedZoom = clampZoom(nextZoom, maxZoomRef.current);
    if (!viewport || !image || clampedZoom === zoomRef.current) return;
    const rect = image.getBoundingClientRect();
    pendingAnchorRef.current = {
      clientX,
      clientY,
      imageRatioX: anchorRatio(clientX, rect.left, rect.width),
      imageRatioY: anchorRatio(clientY, rect.top, rect.height),
    };
    zoomRef.current = clampedZoom;
    setZoom(clampedZoom);
  }, []);

  const zoomFromCenter = useCallback(
    (factor: number) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const rect = viewport.getBoundingClientRect();
      setAnchoredZoom(
        zoomRef.current * factor,
        rect.left + rect.width / HALF,
        rect.top + rect.height / HALF,
      );
    },
    [setAnchoredZoom],
  );

  // 画布（含浮条、切换箭头）上的滚轮全部在这里消化：视口自己不滚，也不冒泡到外层。
  // 外层包括对话区滚动和 window 上的应用整体缩放（Ctrl + 滚轮仍只缩放图片）。
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const viewport = viewportRef.current;
    if (!viewport) return;
    const page = { width: viewport.clientWidth, height: viewport.clientHeight };
    const action = resolveWheelAction(event, page);
    if (action.kind === "zoom") {
      const modified = event.ctrlKey || event.metaKey;
      // macOS（§45）：捏合手势进行中由 gesture 事件缩放，同时合成的 Ctrl+滚轮不再叠加。
      if (mac && gestureRef.current) return;
      const next =
        mac && modified
          ? nextMacWheelZoom(zoomRef.current, action.pixelDelta, maxZoomRef.current)
          : nextWheelZoom(zoomRef.current, action.pixelDelta, maxZoomRef.current);
      setAnchoredZoom(next, event.clientX, event.clientY);
    } else if (action.kind === "pan") {
      viewport.scrollLeft += action.dx;
      viewport.scrollTop += action.dy;
    }
  };
  useNativeWheel(frameRef, onWheel, resetKey);

  // macOS（§45）：WKWebView 的触控板捏合走 WebKit 手势事件，不一定有 Ctrl+滚轮，只听滚轮时
  // 捏合时灵时不灵；按手势的 scale 相对起始倍率、以手指位置为锚点缩放。
  useEffect(() => {
    const frame = frameRef.current;
    if (!mac || !frame) return;
    let startZoom = DEFAULT_ZOOM;
    const onGesture = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      const gesture = event as WebKitGestureEvent;
      if (event.type === "gesturestart") {
        gestureRef.current = true;
        startZoom = zoomRef.current;
      } else if (event.type === "gestureend") {
        gestureRef.current = false;
      } else if (Number.isFinite(gesture.scale) && gesture.scale > 0) {
        setAnchoredZoom(startZoom * gesture.scale, gesture.clientX, gesture.clientY);
      }
    };
    for (const type of GESTURE_EVENTS) frame.addEventListener(type, onGesture, NON_PASSIVE);
    return () => {
      for (const type of GESTURE_EVENTS) frame.removeEventListener(type, onGesture);
      gestureRef.current = false;
    };
  }, [mac, resetKey, setAnchoredZoom]);

  const rotateBy = useCallback((delta: number) => {
    pendingRecenterRef.current = true;
    setRotation((current) => normalizeRotation(current, delta));
  }, []);

  const fitToWindow = useCallback(() => {
    pendingRecenterRef.current = true;
    zoomRef.current = DEFAULT_ZOOM;
    setZoom(DEFAULT_ZOOM);
    setRecenterTick((tick) => tick + 1);
  }, []);

  return {
    frameRef,
    viewportRef,
    imageRef,
    zoom,
    rotation,
    panning: pan.panning,
    pannable,
    naturalSize,
    viewportSize,
    fittedSize,
    maxZoom,
    viewportHandlers: pan.handlers,
    onImageLoad: (event) =>
      setNaturalSize({
        width: event.currentTarget.naturalWidth,
        height: event.currentTarget.naturalHeight,
      }),
    zoomIn: () => zoomFromCenter(ZOOM_BUTTON_FACTOR),
    zoomOut: () => zoomFromCenter(1 / ZOOM_BUTTON_FACTOR),
    rotateBy,
    fitToWindow,
  };
}
