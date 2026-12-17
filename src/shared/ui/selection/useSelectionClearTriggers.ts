import { useEffect, useRef } from "react";
import { SELECTION_CLEAR_KEY, SELECTION_INTERACTIVE_SELECTOR } from "./constants";
import type { SelectionStore } from "./selectionStore";

export interface SelectionClearOptions {
  /** 列表容器选择器：只有点在它里面的空白处才清空。 */
  areaSelector: string;
  /** 列表项选择器：点在列表项上不算空白（交给列表项自己的点击处理）。 */
  itemSelector: string;
  /** 返回 `true` 时 Esc 不清空（如确认框开着，Esc 只该关确认框）。 */
  suspendEsc?: () => boolean;
  /** 卸载时的额外清理（在清空选区之后调用）。 */
  onUnmount?: () => void;
}

/**
 * 多选的「取消」触发：按 Esc、单击列表空白处；列表卸载时清空选区。
 * 一个列表挂一次（挂在列表的宿主组件上）。
 */
export function useSelectionClearTriggers(store: SelectionStore, options: SelectionClearOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== SELECTION_CLEAR_KEY || store.getState().ids.length === 0) return;
      if (optionsRef.current.suspendEsc?.()) return;
      store.getState().clear();
    };
    const onClick = (e: MouseEvent) => {
      if (store.getState().ids.length === 0) return;
      const target = e.target instanceof Element ? e.target : null;
      const { areaSelector, itemSelector } = optionsRef.current;
      if (!target?.closest(areaSelector)) return;
      if (target.closest(`${itemSelector}, ${SELECTION_INTERACTIVE_SELECTOR}`)) return;
      store.getState().clear();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClick);
      store.getState().clear();
      optionsRef.current.onUnmount?.();
    };
  }, [store]);
}
