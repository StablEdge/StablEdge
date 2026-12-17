/**
 * 文档预览的键盘翻页：←↑PageUp 上一页，→↓PageDown 下一页，Home / End 首末页，
 * 空格下一页、Shift+空格上一页。
 *
 * - 焦点在预览区内时生效；正在改文字、在下拉 / 菜单 / 表格这类自带方向键的控件里时不拦。
 * - 鼠标停在预览区上也算，但只在当时没有任何控件持有焦点时（焦点在对话框、文件树里绝不抢），
 *   且没有别的模态框盖在上面。
 * - 走冒泡阶段并认 defaultPrevented：媒体查看器等先处理了的按键不再翻页。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { PageStep } from "./constants";
import { pagingStepFor, resolvePageIndex } from "./pagingKeys";

export interface DocKeyPagingOptions {
  containerRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onStep: (step: PageStep) => void;
}

export function useDocKeyPaging({ containerRef, enabled, onStep }: DocKeyPagingOptions): void {
  const latest = useRef(onStep);
  useLayoutEffect(() => {
    latest.current = onStep;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;
    let hovered = false;
    const onEnter = () => {
      hovered = true;
    };
    const onLeave = () => {
      hovered = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const step = pagingStepFor(event, { container, hovered });
      if (!step) return;
      event.preventDefault();
      latest.current(step);
    };
    container.addEventListener("mouseenter", onEnter);
    container.addEventListener("mouseleave", onLeave);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      container.removeEventListener("mouseenter", onEnter);
      container.removeEventListener("mouseleave", onLeave);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [containerRef, enabled]);
}

export interface DocPageNavigationOptions {
  current: number;
  count: number;
  /** 换到指定页（只在页码真的变化时调用）。 */
  goTo: (index: number) => void;
}

/**
 * 分页文档的翻页入口：返回要挂到预览区根节点的 ref（键盘 / 悬停翻页的范围），
 * 以及供按钮复用的 step（越界夹到首末页）。
 */
export function useDocPageNavigation({ current, count, goTo }: DocPageNavigationOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const step = useCallback(
    (pageStep: PageStep) => {
      const next = resolvePageIndex(pageStep, current, count);
      if (next >= 0 && next !== current) goTo(next);
    },
    [count, current, goTo],
  );
  useDocKeyPaging({ containerRef, enabled: count > 0, onStep: step });
  return { containerRef, step };
}
