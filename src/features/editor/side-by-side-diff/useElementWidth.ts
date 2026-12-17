import { useEffect, useRef, useState, type RefObject } from "react";
import { DIFF_WIDTH_SETTLE_MS } from "./constants";

/**
 * 观察元素宽度（px），变化后防抖 {@link DIFF_WIDTH_SETTLE_MS} 才更新，拖分屏时不反复重排。
 * 尚未测量时为 0。
 */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setWidth(next), DIFF_WIDTH_SETTLE_MS);
    });
    observer.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, []);
  return [ref, width];
}
