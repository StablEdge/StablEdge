import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

export interface SelectionBarWidth<T extends HTMLElement> {
  /** 浮条实际宽度（px），没挂上时为 0（不夹）。 */
  width: number;
  /** 浮条实际高度（px），没挂上时为 0（按默认高度算上下翻转）。 */
  height: number;
  /** 挂到浮条元素的 ref：同时填 barRef，并在元素挂上 / 卸下时触发重量。 */
  barRefCallback: (element: T | null) => void;
}

/**
 * 浮条的实际宽、高（px），供夹边用。在绘制前量，第一帧不会先画在界外。
 * 浮条放在 OverlayPortal（FloatingPortal）里：portal 节点在它自己的 layout effect 里才建好，浮条比
 * 本组件的 layout effect 晚挂上，且挂上时只重渲 portal、不重渲本组件；所以用回调 ref 记下元素
 * （存进 state），元素挂上那一刻触发本组件重渲再量（11-23 ⑤ 验收返工）。
 * `layoutKey` 由调用方拼出决定浮条内容的状态（按钮行 / 写备注 / 分屏选择、已复制），变了就重量。
 */
export function useSelectionBarWidth<T extends HTMLElement>(
  barRef: RefObject<T | null>,
  layoutKey: string,
): SelectionBarWidth<T> {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const barRefCallback = useCallback(
    (next: T | null) => {
      barRef.current = next;
      setElement(next);
    },
    [barRef],
  );
  useLayoutEffect(() => {
    const next = element?.offsetWidth ?? 0;
    if (next !== width) setWidth(next);
    const nextHeight = element?.offsetHeight ?? 0;
    if (nextHeight !== height) setHeight(nextHeight);
  }, [element, layoutKey, width, height]);
  return { width, height, barRefCallback };
}
