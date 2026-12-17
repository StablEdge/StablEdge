import { useEffect, useId, useRef, type RefObject } from "react";
import { setOwnerFlash } from "../markdown-annotations/annotationHighlights";
import { FLASH_DURATION_MS, SCROLL_TARGET_RATIO } from "../markdown-annotations/constants";
import { REVEAL_IMAGE_TAG, REVEAL_WAIT_TIMEOUT_MS } from "./constants";
import { markRevealConsumed, usePendingReveal } from "./pendingReveal";
import { sourceLineCount, sourceLineToRange } from "./sourceLineToDom";

export interface MarkdownRevealOptions {
  /** 预览中的文件路径；不传（知识库、演示等非文件预览）时不响应定位请求。 */
  path: string | undefined;
  articleRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  /** 去掉备注块后的正文；备注块在文件末尾，行号与源文件一致。 */
  body: string;
  /** 正文已全部挂上（大文档分块显示完）；之前不定位，免得停在还没长出来的半路上。 */
  ready: boolean;
}

function hasRenderedContent(article: HTMLElement): boolean {
  return !!article.textContent?.trim() || article.getElementsByTagName(REVEAL_IMAGE_TAG).length > 0;
}

/** 与备注定位同一口径：目标离可视区顶部留出 SCROLL_TARGET_RATIO，平滑滚动。 */
function scrollToTop(scroller: HTMLElement, top: number): void {
  const offset = scroller.clientHeight * SCROLL_TARGET_RATIO;
  scroller.scrollTo({ top: Math.max(0, top - offset), behavior: "smooth" });
}

function scrollToRange(scroller: HTMLElement, range: Range): void {
  const rect = range.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  scrollToTop(scroller, scroller.scrollTop + rect.top - box.top);
}

/**
 * Markdown 渲染态响应编辑器的定位请求（对话里点 Agent 的改动 → `editorStore.revealRange`）：
 * 等正文渲染出来，滚到改动行并闪烁高亮。只画 CSS Highlight，不动用户选区，
 * 否则会弹出划词浮条。源码行对不上渲染文字时按行号比例滚动兜底。
 */
export function useMarkdownReveal({
  path,
  articleRef,
  scrollRef,
  body,
  ready,
}: MarkdownRevealOptions): void {
  const request = usePendingReveal(path);
  const owner = useId();
  const handledNonceRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  useEffect(() => {
    if (!request || !ready || handledNonceRef.current === request.nonce) return;
    const article = articleRef.current;
    if (!article) return;

    const flash = (range: Range) => {
      setOwnerFlash(owner, range);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        setOwnerFlash(owner, null);
      }, FLASH_DURATION_MS);
    };
    const reveal = (scroller: HTMLElement) => {
      handledNonceRef.current = request.nonce;
      markRevealConsumed(request.nonce);
      const source = bodyRef.current;
      const range = sourceLineToRange(source, request.startLine, request.endLine, article);
      if (range) {
        scrollToRange(scroller, range);
        flash(range);
        return;
      }
      const ratio = (request.startLine - 1) / sourceLineCount(source);
      scrollToTop(scroller, ratio * scroller.scrollHeight);
    };

    let frame: number | null = null;
    let timer: number | null = null;
    const attempt = () => {
      frame = null;
      const scroller = scrollRef.current;
      if (!scroller || !hasRenderedContent(article)) return;
      stop();
      reveal(scroller);
    };
    // XMarkdown 先挂空壳、随后才解析出正文；文件内容也可能还在读。有字了再定位，同一帧的多次变化合并。
    const observer = new MutationObserver(() => {
      if (frame === null) frame = window.requestAnimationFrame(attempt);
    });
    const stop = () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
      if (timer !== null) window.clearTimeout(timer);
      frame = null;
      timer = null;
    };

    attempt();
    if (handledNonceRef.current === request.nonce) return;
    observer.observe(article, { childList: true, subtree: true, characterData: true });
    timer = window.setTimeout(stop, REVEAL_WAIT_TIMEOUT_MS);
    return stop;
  }, [articleRef, owner, ready, request, scrollRef]);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      setOwnerFlash(owner, null);
    },
    [owner],
  );
}
