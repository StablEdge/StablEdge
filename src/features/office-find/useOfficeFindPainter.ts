/**
 * 把一块 DOM 里的命中登记到 CSS Custom Highlight（与对话查找同一组高亮名，按 owner 合并）。
 *
 * `resolve` 按 DOM 现状算出全部命中和当前命中；DOM 变了（打字、撤销后整页重建）下一帧重算。
 * 高亮不改 DOM，所以 MutationObserver 不会被自己触发。`revealNonce` 变化时把当前命中滚进视口
 * （0 表示还没跳过，不滚）。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { FIND_REPAINT_OBSERVER_OPTIONS } from "../conversation-find/constants";
import { clearOwnerFindRanges, setOwnerFindRanges } from "../conversation-find/findHighlights";
import { findScrollBehavior } from "../conversation-find/findMotion";

export interface OfficeFindPaint {
  matches: Range[];
  current: Range | null;
}

export type OfficeFindResolver = (container: HTMLElement) => OfficeFindPaint;

function scrollRangeIntoView(range: Range) {
  const node = range.startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  element?.scrollIntoView?.({
    block: "nearest",
    inline: "nearest",
    behavior: findScrollBehavior(),
  });
}

export function useOfficeFindPainter(
  owner: string,
  container: HTMLElement | null,
  resolve: OfficeFindResolver | null,
  revealNonce: number,
): void {
  const resolveRef = useRef(resolve);
  const currentRef = useRef<Range | null>(null);
  useLayoutEffect(() => {
    resolveRef.current = resolve;
  });

  useLayoutEffect(() => {
    if (!container || !resolve) {
      clearOwnerFindRanges(owner);
      currentRef.current = null;
      return;
    }
    let frame = 0;
    const paint = () => {
      const latest = resolveRef.current;
      if (!latest) return;
      const next = latest(container);
      currentRef.current = next.current;
      setOwnerFindRanges(owner, {
        matches: next.matches.filter((range) => range !== next.current),
        current: next.current,
      });
    };
    paint();
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        paint();
      });
    });
    observer.observe(container, FIND_REPAINT_OBSERVER_OPTIONS);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [owner, container, resolve]);

  useEffect(() => () => clearOwnerFindRanges(owner), [owner]);

  useEffect(() => {
    if (revealNonce === 0) return;
    const range = currentRef.current;
    if (range && !range.collapsed) scrollRangeIntoView(range);
    // container 也在依赖里：备注条这类跳过去才出现的容器，出现后再滚一次。
  }, [revealNonce, container]);
}
