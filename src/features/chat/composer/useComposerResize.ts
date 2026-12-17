import { useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  COMPOSER_DEFAULT_STOP_LINES,
  COMPOSER_MAX_HEIGHT_CSS,
  COMPOSER_SINGLE_STOP,
  COMPOSER_RESIZE_FLICK_IDLE_MS,
  COMPOSER_RESIZE_FLICK_MS,
  PREF_KEY_COMPOSER_HEIGHT_STOP,
  composerMaxHeightPx,
  composerStopHeights,
  nearestStop,
  parseHeightStop,
  rubberBand,
  serializeHeightStop,
  stopMaxHeightCss,
  stopMinHeightCss,
  type ComposerHeightStop,
  type ComposerStopPx,
} from "./composerResizeStops";

interface DragSession {
  pointerId: number;
  y0: number;
  h0: number;
  lastY: number;
  lastT: number;
  /** 向上为正，px/ms，做了平滑。 */
  velocity: number;
  height: number;
  stops: ComposerStopPx[];
}

export interface ComposerResizeDrag {
  heightPx: number;
  /** 松手会落到的档。 */
  target: ComposerHeightStop;
}

function measure(el: HTMLElement): { lineHeight: number; maxPx: number } {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.6;
  const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return { lineHeight, maxPx: composerMaxHeightPx(remPx, window.innerHeight) };
}

/**
 * 输入框拖动调高（P-039）：顶边的拖动条交给 `gripProps`，编辑区套上 `editableStyle`。
 * 拖动中按手指位置定高（超限橡皮筋），松手按最后速度外推后回弹到最近一档并记住；双击回默认。
 * `allowSingle`：默认档下面多一档一行模式；`singleLine` 只在松手落档后变，拖动中版式不跳。
 */
export function useComposerResize(
  editableRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  allowSingle = false,
) {
  const stop = parseHeightStop(
    useUiPreferences((s) => s.values[PREF_KEY_COMPOSER_HEIGHT_STOP]),
    allowSingle,
  );
  const setPref = useUiPreferences((s) => s.set);
  const [drag, setDrag] = useState<ComposerResizeDrag | null>(null);
  const session = useRef<DragSession | null>(null);

  const remember = (next: ComposerHeightStop) =>
    setPref(PREF_KEY_COMPOSER_HEIGHT_STOP, serializeHeightStop(next));

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    const el = editableRef.current;
    if (!enabled || !el || (event.button ?? 0) !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const { lineHeight, maxPx } = measure(el);
    const h0 = el.offsetHeight;
    const stops = composerStopHeights(lineHeight, maxPx, allowSingle);
    session.current = {
      pointerId: event.pointerId,
      y0: event.clientY,
      h0,
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      height: h0,
      stops,
    };
    setDrag({ heightPx: h0, target: nearestStop(h0, stops).stop });
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const s = session.current;
    if (!s || s.pointerId !== event.pointerId) return;
    const now = performance.now();
    const dt = Math.max(1, now - s.lastT);
    s.velocity = 0.7 * s.velocity + 0.3 * ((s.lastY - event.clientY) / dt);
    s.lastY = event.clientY;
    s.lastT = now;
    const lo = s.stops[0].px;
    const hi = s.stops[s.stops.length - 1].px;
    s.height = rubberBand(s.h0 + (s.y0 - event.clientY), lo, hi);
    setDrag({ heightPx: s.height, target: nearestStop(s.height, s.stops).stop });
  };

  const finish = (event: PointerEvent<HTMLElement>) => {
    const s = session.current;
    if (!s || s.pointerId !== event.pointerId) return;
    session.current = null;
    const idle = performance.now() - s.lastT > COMPOSER_RESIZE_FLICK_IDLE_MS;
    const projected = s.height + (idle ? 0 : s.velocity * COMPOSER_RESIZE_FLICK_MS);
    remember(nearestStop(projected, s.stops).stop);
    setDrag(null);
  };

  const editableStyle: CSSProperties = {
    maxHeight: drag ? COMPOSER_MAX_HEIGHT_CSS : stopMaxHeightCss(stop),
  };
  const minHeight = drag ? `${drag.heightPx}px` : stopMinHeightCss(stop);
  if (minHeight) editableStyle.minHeight = minHeight;

  return {
    stop,
    singleLine: stop === COMPOSER_SINGLE_STOP,
    drag,
    editableStyle,
    gripProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onDoubleClick: () => remember(COMPOSER_DEFAULT_STOP_LINES),
    },
  };
}
