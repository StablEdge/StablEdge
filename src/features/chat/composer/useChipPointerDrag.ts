/**
 * 按住 chip 拖到别处换位置。
 *
 * 不用 HTML5 DnD：Tauri 默认 `dragDropEnabled` 时 WebView2 拦截原生拖放，页面内 `drop`
 * 根本不触发（chip「拖不动」的根因），与 `platform/localFileDrag` 同样改用指针事件。
 * 跟手 chip 与放大镜窗孔见 `chipDragVisuals`，落点光标见 `dropCaret`（选中文字拖动共用）。
 */
import { useEffect } from "react";
import type React from "react";
import { DRAG_THRESHOLD_PX } from "../../../platform/localFileDrag";
import { CHIP_SELECTOR, createDropCaret, placeDropCaret } from "./dropCaret";
import {
  createDragGhost,
  createDragLoupe,
  type DragGhost,
  type DragLoupe,
} from "./chipDragVisuals";

export { DROP_CARET_ATTR } from "./dropCaret";

/** 拖动中的 chip 半透明，落点处显示一条品牌色插入光标。 */
const DRAGGING_CHIP_CLASS = "opacity-40";

interface DragSession {
  chip: HTMLElement;
  startX: number;
  startY: number;
  dragging: boolean;
  ghost: DragGhost | null;
  loupe: DragLoupe | null;
  frame: number;
}

export function useChipPointerDrag(
  editableRef: React.RefObject<HTMLElement | null>,
  onMoved: () => void,
  disabled = false,
) {
  useEffect(() => {
    const el = editableRef.current;
    if (!el || disabled) return undefined;
    const caret = createDropCaret();
    let session: DragSession | null = null;
    let suppressClick = false;

    /** 收尾；跟手 chip 滑到 chip 最终所在处（落点或原位）再消失。 */
    const finish = (settle = true) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      const current = session;
      session = null;
      if (!current) return;
      cancelAnimationFrame(current.frame);
      current.chip.classList.remove(DRAGGING_CHIP_CLASS);
      caret.remove();
      el.normalize();
      current.loupe?.remove();
      if (settle && current.chip.isConnected) current.ghost?.settle(current.chip);
      else current.ghost?.remove();
    };
    const onMove = (event: PointerEvent) => {
      if (!session) return;
      if (!session.dragging) {
        const moved = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
        if (moved < DRAG_THRESHOLD_PX) return;
        session.dragging = true;
        // 抓取偏移按按下点算：用过阈值时的指针算会让 chip 一出来就跳开阈值那几像素。
        session.ghost = createDragGhost(session.chip, session.startX, session.startY);
        session.loupe = createDragLoupe();
        session.chip.classList.add(DRAGGING_CHIP_CLASS);
        window.getSelection()?.removeAllRanges();
        window.addEventListener("keydown", onKeyDown, true);
      }
      event.preventDefault();
      session.ghost?.move(event.clientX, event.clientY);
      placeDropCaret(el, caret, session.chip, event.clientX, event.clientY);
      // 窗孔要克隆整个编辑区，按帧合并，不跟每个 pointermove 跑。
      const current = session;
      cancelAnimationFrame(current.frame);
      current.frame = requestAnimationFrame(() => current.loupe?.update(el, caret));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !session?.dragging) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClick = true;
      finish();
    };
    const onUp = () => {
      const current = session;
      if (current?.dragging) {
        // 松手后浏览器还会补发一次 click，不能让它触发「回跳引用 / 看大图」。
        suppressClick = true;
        if (caret.isConnected) {
          caret.replaceWith(current.chip);
          finish();
          onMoved();
          return;
        }
      }
      finish();
    };
    const onCancel = () => finish();
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const chip = (event.target as Element | null)?.closest?.(CHIP_SELECTOR);
      if (!(chip instanceof HTMLElement) || chip === el || !el.contains(chip)) return;
      // 不让按下 chip 开始一段文本选区，否则拖动会变成框选。
      event.preventDefault();
      suppressClick = false;
      session = {
        chip,
        startX: event.clientX,
        startY: event.clientY,
        dragging: false,
        ghost: null,
        loupe: null,
        frame: 0,
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    };
    const onClickCapture = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("click", onClickCapture, true);
    return () => {
      finish(false);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("click", onClickCapture, true);
    };
  }, [editableRef, disabled, onMoved]);
}
