/**
 * 预览 iframe 换了文档（srcDoc 刷新）后，让注释层的元素引用跟到新文档。
 *
 * 选中时记下元素的唯一选择器；iframe 每次 load 后用它在新文档里重新找：找到就换成新元素，
 * 找不到就交给调用方关闭评论框。悬停元素直接清空（下一次指针移动会重新命中）。
 * 不依赖注释模式是否开启：评论框打开期间若仍发生了替换（兜底），也要能接上。
 */
import { useEffect, useRef, type RefObject } from "react";
import { frameDocument } from "./useFrameTracking";

export interface FrameRebindHandlers {
  /** 新文档里找到的元素（null = 找不到）。只在有选中元素时调用。 */
  onRebind: (element: Element | null) => void;
  /** 每次 load 都调用：清掉悬停等只对旧文档有效的状态。 */
  onReload: () => void;
}

export function useFrameRebind(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  selector: string | null,
  handlers: FrameRebindHandlers,
): void {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const onLoad = () => {
      handlersRef.current.onReload();
      const current = selectorRef.current;
      if (!current) return;
      let found: Element | null;
      try {
        found = frameDocument(iframe)?.querySelector(current) ?? null;
      } catch {
        found = null;
      }
      handlersRef.current.onRebind(found);
    };
    iframe.addEventListener("load", onLoad);
    return () => iframe.removeEventListener("load", onLoad);
  }, [iframeRef]);
}
