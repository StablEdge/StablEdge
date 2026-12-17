import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isPreviewScroll } from "../markdown-annotations/selectionBarState";
import type { EditorSelectionSnapshot } from "./selectionToolbarTypes";

export interface HeldSelection<A> {
  /** 浮条正在显示的选区；写备注 / 选分屏时冻结，编辑器那边选区丢了也不收。 */
  held: EditorSelectionSnapshot<A> | null;
  /** 收起；同一个快照对象不会再弹出来，等编辑器给新选区。 */
  hide: () => void;
  /** 从外部指定一个快照来显示（右键菜单等入口），不管编辑器当前的选区。 */
  show: (snapshot: EditorSelectionSnapshot<A>) => void;
}

/**
 * 浮条跟着编辑器的选区显隐：新快照弹出、选区清空收起；按住不放（`frozen`）时不跟。
 * 与 Markdown 浮条一样，点浮条外面、Esc、编辑区滚动、窗口缩放会收起；窗口失焦只在没冻结时收。
 */
export function useHeldSelection<A>(
  selection: EditorSelectionSnapshot<A> | null,
  frozen: boolean,
  barRef: RefObject<HTMLElement | null>,
  scrollRootRef?: { readonly current: HTMLElement | null },
): HeldSelection<A> {
  const [held, setHeld] = useState<EditorSelectionSnapshot<A> | null>(null);
  const dismissedRef = useRef<EditorSelectionSnapshot<A> | null>(null);
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;

  useEffect(() => {
    if (frozenRef.current) return;
    setHeld(selection && selection !== dismissedRef.current ? selection : null);
  }, [selection]);

  const hide = useCallback(() => {
    setHeld((current) => {
      if (current) dismissedRef.current = current;
      return null;
    });
  }, []);

  const show = useCallback((snapshot: EditorSelectionSnapshot<A>) => setHeld(snapshot), []);

  const shown = held !== null;
  useEffect(() => {
    if (!shown) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const onScroll = (event: Event) => {
      if (isPreviewScroll(event.target, scrollRootRef?.current ?? null)) hide();
    };
    const onBlur = () => {
      if (!frozenRef.current) hide();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", onBlur);
    };
  }, [barRef, hide, scrollRootRef, shown]);

  return { held, hide, show };
}
