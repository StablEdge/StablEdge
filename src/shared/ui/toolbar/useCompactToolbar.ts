import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TOOLBAR_OVERFLOW_TOLERANCE_PX } from "./toolbarConstants";

function overflows(element: HTMLElement): boolean {
  return element.scrollWidth - element.clientWidth > TOOLBAR_OVERFLOW_TOLERANCE_PX;
}

/**
 * 工具条一行放不下完整内容时返回 true（调用方据此只显示图标）。
 *
 * - 完整模式下按单行排，内容比容器宽时 scrollWidth > clientWidth：记下这时的完整宽度，切到收起。
 *   每次渲染后在绘制前量一次（内容随 props 变了也能接住），第一帧不会先画出被挤的样子。
 * - 收起后容器宽度（ResizeObserver）回到完整宽度以上才展开；展开后放不下会被上一条再收回去。
 * - 子组件自己变了内容（按钮出现 / 消失、文字变了）不会重渲本组件，用 MutationObserver 接：
 *   完整模式下直接重量；收起模式下先退回完整模式重量（记下的完整宽度可能已经过时）。
 *
 * 约定：收起 / 展开只能改 class、title 等属性，不能增删节点，否则会被 MutationObserver 当成内容变化；
 * 每次切换后还会丢掉这次提交产生的变更记录，双保险避免来回切。
 */
export function useCompactToolbar(element: HTMLElement | null): boolean {
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(compact);
  compactRef.current = compact;
  /** 最近一次完整模式下内容的宽度（含内边距，与 clientWidth 同口径）。 */
  const fullWidthRef = useRef(0);
  const mutationRef = useRef<MutationObserver | null>(null);

  useLayoutEffect(() => {
    if (!element || compact || !overflows(element)) return;
    fullWidthRef.current = element.scrollWidth;
    setCompact(true);
  });

  useLayoutEffect(() => {
    mutationRef.current?.takeRecords();
  }, [compact]);

  useEffect(() => {
    if (!element) return undefined;
    const measure = () => {
      if (!compactRef.current) {
        if (!overflows(element)) return;
        fullWidthRef.current = element.scrollWidth;
        setCompact(true);
      } else if (element.clientWidth >= fullWidthRef.current) {
        setCompact(false);
      }
    };
    const onContentChange = () => {
      if (compactRef.current) setCompact(false);
      else measure();
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(element);
    const mutation = new MutationObserver(onContentChange);
    mutation.observe(element, { childList: true, subtree: true, characterData: true });
    mutationRef.current = mutation;
    return () => {
      resize?.disconnect();
      mutation.disconnect();
      mutationRef.current = null;
    };
  }, [element]);

  return compact;
}
