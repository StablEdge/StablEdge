import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import {
  DRAG_PAN_THRESHOLD_PX,
  MIDDLE_POINTER_BUTTON,
  PAN_IGNORE_SELECTOR,
  PRIMARY_POINTER_BUTTON,
} from "./zoomPanConstants";

interface PanSession {
  pointerId: number;
  clientX: number;
  clientY: number;
  scrollLeft: number;
  scrollTop: number;
  /** 中键按下即生效；左键要移动超过阈值才生效，之前仍可能只是一次单击。 */
  active: boolean;
}

export interface PointerPanHandlers {
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  onAuxClick: (event: MouseEvent<HTMLDivElement>) => void;
  onClickCapture: (event: MouseEvent<HTMLDivElement>) => void;
}

export interface PointerPan {
  panning: boolean;
  handlers: PointerPanHandlers;
}

function isPanIgnoredTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(PAN_IGNORE_SELECTOR) !== null;
}

/**
 * 拖动平移滚动视口：中键随时可拖；左键只在图片超出视口（`pannable`）时可拖，
 * 在按钮、浮条等控件上按下不算。左键拖过之后吞掉随后那次 click，
 * 免得查看器把「在留白处拖完松手」当成点遮罩关闭；没拖动的单击照常放行。
 * 右键不处理，右键菜单不受影响。
 */
export function usePointerPan(resetKey: string, pannable: boolean): PointerPan {
  const sessionRef = useRef<PanSession | null>(null);
  const draggedRef = useRef(false);
  const [panning, setPanning] = useState(false);

  useEffect(() => {
    sessionRef.current = null;
    draggedRef.current = false;
    setPanning(false);
  }, [resetKey]);

  const activate = (viewport: HTMLDivElement, session: PanSession) => {
    session.active = true;
    viewport.setPointerCapture?.(session.pointerId);
    setPanning(true);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    draggedRef.current = false;
    const middle = event.button === MIDDLE_POINTER_BUTTON;
    const primary =
      event.button === PRIMARY_POINTER_BUTTON && pannable && !isPanIgnoredTarget(event.target);
    if (!middle && !primary) return;
    // 中键在 Windows 上默认会进入自动滚动模式，必须拦下；左键不拦，保留单击与焦点的默认行为。
    if (middle) event.preventDefault();
    const viewport = event.currentTarget;
    const session: PanSession = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
      active: false,
    };
    sessionRef.current = session;
    if (middle) activate(viewport, session);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.clientX;
    const dy = event.clientY - session.clientY;
    if (!session.active) {
      if (Math.hypot(dx, dy) < DRAG_PAN_THRESHOLD_PX) return;
      draggedRef.current = true;
      activate(event.currentTarget, session);
    }
    event.preventDefault();
    event.currentTarget.scrollLeft = session.scrollLeft - dx;
    event.currentTarget.scrollTop = session.scrollTop - dy;
  };

  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (session.active) event.currentTarget.releasePointerCapture?.(event.pointerId);
    sessionRef.current = null;
    setPanning(false);
  };

  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!draggedRef.current) return;
    draggedRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    panning,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onAuxClick: (event) => event.preventDefault(),
      onClickCapture,
    },
  };
}
