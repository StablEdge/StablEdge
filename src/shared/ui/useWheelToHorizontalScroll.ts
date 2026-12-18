import { useEffect, useRef, type RefObject } from "react";

/** scrollWidth 比 clientWidth 多出这么多像素才算横向溢出（吸收子像素取整）。 */
const OVERFLOW_EPSILON_PX = 1;

/**
 * 竖向滚轮在横向溢出的条带上改成横向滚动，并拦下页面默认滚动（0.4.7 日志 B2）。
 *
 * 不能用 React `onWheel`：React 在根节点上把 wheel 注册成 passive 监听，里面的
 * `preventDefault` 无效，控制台还会告警。这里直接挂原生监听并声明 `passive: false`。
 * 是否溢出按元素当下的尺寸判断，不依赖渲染时的状态。
 */
export function useWheelToHorizontalScroll(
  ref: RefObject<HTMLElement | null>,
  onScrolled?: () => void,
): void {
  const onScrolledRef = useRef(onScrolled);
  onScrolledRef.current = onScrolled;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + OVERFLOW_EPSILON_PX) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      event.preventDefault();
      el.scrollLeft += delta;
      onScrolledRef.current?.();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ref]);
}
