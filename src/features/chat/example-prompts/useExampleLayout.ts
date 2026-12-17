/**
 * 布局档位：分屏窄栏（compact）由调用方给；卡片区实测内宽不到 360px 时再降到一列。
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import { EXAMPLE_LAYOUTS, EXAMPLE_NARROW_MAX_WIDTH_PX, type ExampleLayout } from "./constants";

export function exampleLayoutFor(compact: boolean, widthPx: number): ExampleLayout {
  // 还没量到宽度（0）时按调用方给的档位先排，避免首帧闪成一列。
  if (widthPx > 0 && widthPx < EXAMPLE_NARROW_MAX_WIDTH_PX) return EXAMPLE_LAYOUTS.narrow;
  return compact ? EXAMPLE_LAYOUTS.compact : EXAMPLE_LAYOUTS.regular;
}

export function useExampleLayout(
  ref: RefObject<HTMLElement | null>,
  compact: boolean,
): ExampleLayout {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      setWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return exampleLayoutFor(compact, width);
}
