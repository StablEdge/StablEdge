import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { buildTextIndex, rangeContainsPoint, rangeFromAnchor } from "./annotationAnchor";
import { hasAgentReply, type MarkdownAnnotation } from "./annotationFormat";
import {
  clearOwner,
  setOwnerFlash,
  setOwnerHighlights,
  setOwnerStates,
} from "./annotationHighlights";
import { FLASH_DURATION_MS, SCROLL_TARGET_RATIO, type AnnotationColor } from "./constants";

export interface AnnotationRanges {
  /** 备注 id → 正文里的 Range；原文已被改掉的备注不在其中。 */
  ranges: ReadonlyMap<string, Range>;
  /** 滚动到备注原文并闪烁提示；找不到原文时返回 false。 */
  locate: (id: string) => boolean;
  /** 指针下的备注 id（多条重叠时取最后添加的那条）。 */
  hitTest: (x: number, y: number) => string | null;
}

/**
 * 把备注锚点还原成正文里的 Range 并画出高亮。正文由 XMarkdown 异步渲染，
 * 所以除了内容变化，还要在 DOM 变化后重新解析。
 *
 * 大文档分块渲染期间（`paused`）先不解析：每帧都要追加一批块，每次解析都是对整篇全文重建索引，
 * 总开销近乎平方级；显示完再一次性解析。解析前没有 Range，列表里的「定位」也就不会跳到未渲染的位置。
 */
export function useAnnotationRanges(
  articleRef: RefObject<HTMLElement | null>,
  scrollRef: RefObject<HTMLElement | null>,
  annotations: readonly MarkdownAnnotation[],
  /** 挑选模式里被选中的标注 id。 */
  pickedIds: ReadonlySet<string>,
  paused = false,
): AnnotationRanges {
  const owner = useId();
  const [ranges, setRanges] = useState<ReadonlyMap<string, Range>>(new Map());
  const rangesRef = useRef(ranges);
  const flashTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const article = articleRef.current;
    if (!article || paused) return;
    let frame: number | null = null;
    const resolve = () => {
      frame = null;
      const index = buildTextIndex(article);
      const next = new Map<string, Range>();
      const byColor: Partial<Record<AnnotationColor, Range[]>> = {};
      for (const annotation of annotations) {
        const range = rangeFromAnchor(article, annotation, index);
        if (!range) continue;
        next.set(annotation.id, range);
        (byColor[annotation.color] ??= []).push(range);
      }
      rangesRef.current = next;
      setRanges(next);
      setOwnerHighlights(owner, byColor);
    };
    resolve();
    // 合并同一帧内的多次 DOM 变化，避免流式渲染时反复全文扫描。
    const observer = new MutationObserver(() => {
      if (frame === null) frame = window.requestAnimationFrame(resolve);
    });
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [annotations, articleRef, owner, paused]);

  useEffect(() => {
    const replied: Range[] = [];
    const picked: Range[] = [];
    for (const annotation of annotations) {
      const range = ranges.get(annotation.id);
      if (!range) continue;
      if (hasAgentReply(annotation)) replied.push(range);
      if (pickedIds.has(annotation.id)) picked.push(range);
    }
    setOwnerStates(owner, { replied, picked });
  }, [annotations, owner, pickedIds, ranges]);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      clearOwner(owner);
    },
    [owner],
  );

  const locate = useCallback(
    (id: string) => {
      const range = rangesRef.current.get(id);
      const scroller = scrollRef.current;
      if (!range || !scroller) return false;
      const rect = range.getBoundingClientRect();
      const box = scroller.getBoundingClientRect();
      const top = scroller.scrollTop + rect.top - box.top - box.height * SCROLL_TARGET_RATIO;
      scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      setOwnerFlash(owner, range);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        setOwnerFlash(owner, null);
      }, FLASH_DURATION_MS);
      return true;
    },
    [owner, scrollRef],
  );

  const hitTest = useCallback((x: number, y: number) => {
    let hit: string | null = null;
    for (const [id, range] of rangesRef.current) {
      if (rangeContainsPoint(range, x, y)) hit = id;
    }
    return hit;
  }, []);

  return { ranges, locate, hitTest };
}
