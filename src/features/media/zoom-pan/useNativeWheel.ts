import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { WHEEL_EVENT, WHEEL_LISTENER_OPTIONS } from "./zoomPanConstants";

/**
 * 在元素上原生挂非 passive 的 wheel 监听。React 在根节点挂的 wheel 监听是 passive 的，
 * 在 `onWheel` 里 `preventDefault` 拦不住外层容器滚动，所以要自己挂。
 * `bindKey` 变化（换图）或卸载时解绑；处理函数每次渲染更新，监听本身不重挂。
 */
export function useNativeWheel(
  targetRef: RefObject<HTMLElement | null>,
  handler: (event: WheelEvent) => void,
  bindKey: string,
): void {
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const listener = (event: WheelEvent) => handlerRef.current(event);
    target.addEventListener(WHEEL_EVENT, listener, WHEEL_LISTENER_OPTIONS);
    return () => target.removeEventListener(WHEEL_EVENT, listener, WHEEL_LISTENER_OPTIONS);
  }, [targetRef, bindKey]);
}
