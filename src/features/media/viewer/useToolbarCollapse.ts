/**
 * 工具栏放不下时收起右侧动作组：量工具栏是否溢出，溢出就收进「更多」；
 * 收起后记下展开所需宽度，所在行宽到能放下时再展开（有回差，不会来回抖）。
 * 工具组经 portal 渲染进 `slotRef`，它变宽时工具栏自身未必变宽，所以也观察它。
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

function contentWidth(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return element.clientWidth - padding;
}

export function useToolbarCollapse(
  barRef: RefObject<HTMLElement | null>,
  slotRef: RefObject<HTMLElement | null>,
): boolean {
  const [collapsed, setCollapsed] = useState(false);
  const collapsedRef = useRef(false);
  const expandedWidth = useRef(0);
  const measureRef = useRef(() => {});

  useLayoutEffect(() => {
    measureRef.current = () => {
      const bar = barRef.current;
      const row = bar?.parentElement;
      if (!bar || !row) return;
      if (!collapsedRef.current) {
        if (bar.scrollWidth <= bar.clientWidth) return;
        expandedWidth.current = bar.scrollWidth + (bar.offsetWidth - bar.clientWidth);
        collapsedRef.current = true;
        setCollapsed(true);
      } else if (contentWidth(row) >= expandedWidth.current) {
        collapsedRef.current = false;
        setCollapsed(false);
      }
    };
    // 动作项变化（置灰、增减）也可能改变宽度：每次提交后量一次。
    measureRef.current();
  });

  useEffect(() => {
    const bar = barRef.current;
    const measure = () => measureRef.current();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const element of [bar, bar?.parentElement, slotRef.current]) {
      if (element) observer?.observe(element);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [barRef, slotRef]);

  return collapsed;
}
