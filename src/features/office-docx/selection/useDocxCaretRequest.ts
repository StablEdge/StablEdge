/**
 * 选区收拢后让某段进入编辑、光标落到指定偏移（设计稿第 4 节）。
 * 每份段落副本按自己的 DOM 元素登记一个接收函数（跨页段落两份副本各登记各的），
 * 选区直接对要落光标的那份发请求：不经 props 层层下传，也不让别的段落重渲染。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { domRangeIn, finalTextLength } from "./docxSelectionDom";

type CaretHandler = (offset: number) => boolean;

const handlers = new WeakMap<HTMLElement, CaretHandler>();

/**
 * 发起请求的那份副本。跨页段落两份副本同时进编辑、两个 effect 都会跑：不是它的那份不抢焦点和光标。
 * 拥有者接走后等这一批 effect 跑完（微任务）再清空：按树顺序它可能先跑。
 * 请求发出后拥有者没进编辑时会残留：只挡同一段、还在文档里的另一份副本，别的段和拥有者已卸载时不挡。
 */
let pendingOwner: HTMLElement | null = null;

function paragraphIdOf(el: HTMLElement): string | undefined {
  return el.dataset.docxBlockId ?? el.dataset.docxParaId;
}

/** paragraph 是不是拥有者那一段的另一份副本（这时让拥有者落光标）。 */
function ownedByOtherCopy(paragraph: HTMLElement): boolean {
  const owner = pendingOwner;
  if (!owner || owner === paragraph) return false;
  if (!owner.isConnected) {
    pendingOwner = null;
    return false;
  }
  const id = paragraphIdOf(owner);
  return id !== undefined && id === paragraphIdOf(paragraph);
}

function releaseOwnerLater(owner: HTMLElement): void {
  queueMicrotask(() => {
    if (pendingOwner === owner) pendingOwner = null;
  });
}

/** 请 paragraph 这份副本进入编辑并把光标放在 offset。段落锁住、不可编辑时返回 false。 */
export function requestDocxCaret(paragraph: HTMLElement, offset: number): boolean {
  return handlers.get(paragraph)?.(offset) ?? false;
}

/**
 * 进入编辑时放光标。offset 为 null：放段末（原有行为）；否则是最终版文字（readEditableText 口径）
 * 里的 UTF-16 下标，夹到 [0, 文字长度]。
 */
export function placeEditingCaret(paragraph: HTMLElement, offset: number | null): void {
  let range: Range;
  if (offset === null) {
    range = document.createRange();
    range.selectNodeContents(paragraph);
    range.collapse(false);
  } else {
    const at = Math.min(Math.max(offset, 0), finalTextLength(paragraph));
    range = domRangeIn(paragraph, at, at);
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export interface DocxCaretRequestState {
  /** 段落是否正在编辑。 */
  editing: boolean;
  /** 不在编辑时能不能被请求进入编辑（和双击进编辑同一条件）。 */
  canStart: boolean;
  /**
   * 进入编辑。必须同步 setState（不能 await、setTimeout、startTransition）：请求的那次提交里段落
   * 还没进编辑，就当请求没用上、当场作废；异步进编辑会把正常请求也清掉。
   */
  start: () => void;
}

export interface DocxCaretRequest {
  /**
   * 进入编辑的 effect 里调：聚焦并放光标，有请求放在请求的偏移，没有就放段末（原有行为）。
   * 请求发给了同一段的另一份副本时什么都不做。
   */
  enter: (paragraph: HTMLElement) => void;
  /** 用户自己双击进编辑：丢掉没用上的请求，光标照旧放段末。 */
  clear: () => void;
}

export function useDocxCaretRequest(
  ref: RefObject<HTMLElement | null>,
  state: DocxCaretRequestState,
): DocxCaretRequest {
  const pendingRef = useRef<number | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  // 每次请求都让本段重渲染一次：那一次提交时还没进编辑，请求就没用上，当场作废。
  const [requestTick, setRequestTick] = useState(0);

  // 不带依赖：元素换了（段落标签变化）也跟着重新登记；登记只是一次 WeakMap 写入。
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler: CaretHandler = (offset) => {
      const current = stateRef.current;
      if (current.editing) {
        el.focus({ preventScroll: true });
        placeEditingCaret(el, offset);
        return true;
      }
      if (!current.canStart) return false;
      pendingRef.current = offset;
      pendingOwner = el;
      setRequestTick((tick) => tick + 1);
      current.start();
      return true;
    };
    handlers.set(el, handler);
    return () => {
      if (handlers.get(el) === handler) handlers.delete(el);
    };
  });

  // 不作废的话，之后不走双击进编辑时会拿到旧偏移，光标落在旧位置而不是段末。
  // 放在段落进编辑的 effect 前面跑：同一次提交里已经进了编辑就不动，留给 enter 接走。
  useEffect(() => {
    if (pendingRef.current === null || stateRef.current.editing) return;
    pendingRef.current = null;
    if (pendingOwner === ref.current) pendingOwner = null;
  }, [ref, requestTick]);

  const enter = useCallback((paragraph: HTMLElement) => {
    if (ownedByOtherCopy(paragraph)) return;
    if (pendingOwner === paragraph) releaseOwnerLater(paragraph);
    const offset = pendingRef.current;
    pendingRef.current = null;
    paragraph.focus({ preventScroll: true });
    placeEditingCaret(paragraph, offset);
  }, []);
  const clear = useCallback(() => {
    pendingRef.current = null;
    pendingOwner = null;
  }, []);
  // 引用稳定：段落进编辑的 effect 依赖它，编辑中重渲染不能再放一次光标。
  return useMemo(() => ({ enter, clear }), [enter, clear]);
}
