import { useLayoutEffect, useState, type RefObject } from "react";
import { isNearBottom } from "../../../components/Chat/chatScrollLogic";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";
import { CHAT_FOLLOW_RESUMED } from "./constants";

// 同一对话可以同时出现在多个栏里，阅读状态属于滚动容器，不属于 threadId。
// 只在布局 / 事件回调里查询，不把滚动位置放进 React state 逐帧重渲整棵消息树。
const readingLocks = new WeakMap<HTMLElement, RefObject<boolean>>();

/** 内容变矮后可能已经被夹到底；此时再向下滚或点回底不会产生新的 scroll。 */
export function notifyFollow(root: HTMLElement | null): void {
  root?.dispatchEvent(new Event(CHAT_FOLLOW_RESUMED));
}

export function bindReadingLock(scroller: HTMLElement, lock: RefObject<boolean>): () => void {
  readingLocks.set(scroller, lock);
  return () => readingLocks.delete(scroller);
}

/** 出字或收尾的同一帧，跟随者也可能暂时离底，须以贴底控制器的锁为准。 */
export function isReadingHistory(scroller: HTMLElement): boolean {
  return readingLocks.get(scroller)?.current ?? !isNearBottom(scroller);
}

/**
 * 流式结束时先保留原切片，在布局阶段判断是否正在读这一轮。不能先换成整轮再判断：
 * 全量前插会推走正文，而收起后浏览器已经夹紧 scrollTop，两者都丢失旧视点。
 * 只有相交且离开跟随的轮次延后收起；回到底部后重新按用户偏好渲染折叠。
 */
export function useDeferredTurnFold(
  turnId: string,
  streaming: boolean,
  bodyRef: RefObject<HTMLElement | null>,
): boolean {
  const [pendingId, setPendingId] = useState(streaming ? turnId : null);
  const pending = pendingId === turnId;
  useLayoutEffect(() => {
    if (streaming) {
      setPendingId(turnId);
      return;
    }
    if (!pending) return;
    const body = bodyRef.current;
    const root = body?.closest<HTMLElement>(`[${CHAT_SCROLL_ROOT_ATTR}]`);
    if (!body || !root || !isReadingHistory(root)) {
      setPendingId(null);
      return;
    }
    const rect = body.getBoundingClientRect();
    const viewport = root.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) {
      setPendingId(null);
      return;
    }
    const releaseAtBottom = () => {
      if (root.clientHeight && isNearBottom(root) && !isReadingHistory(root)) setPendingId(null);
    };
    root.addEventListener("scroll", releaseAtBottom, { passive: true });
    root.addEventListener(CHAT_FOLLOW_RESUMED, releaseAtBottom);
    return () => {
      root.removeEventListener("scroll", releaseAtBottom);
      root.removeEventListener(CHAT_FOLLOW_RESUMED, releaseAtBottom);
    };
  }, [bodyRef, pending, streaming, turnId]);
  return !streaming && pending;
}
