/**
 * 查找打开期间按对话全部 segment 计算命中，并把当前命中变成定位请求。
 *
 * 命中按 segment 原文算（渲染窗口没挂载的轮次也计入总数）；流式时只重扫在写的那段
 * （见 ConversationMatchCache）。当前命中按（段, 段内序号）保持，只有它真的换了
 * 或用户主动跳转时才发定位请求，新内容进来不会把视口拽走。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useConversationFindStore, type ConversationFindMatch } from "./conversationFindStore";
import { collectConversationMatches, createMatchCache, matchKey } from "./matchConversation";

const EMPTY_SEGMENTS: never[] = [];
const EMPTY_MATCHES: ConversationFindMatch[] = [];

export interface ConversationFindMatchesState {
  matches: ConversationFindMatch[];
  activeIndex: number;
  next: () => void;
  prev: () => void;
}

export function useConversationFindMatches(
  threadId: string | null,
  open: boolean,
  query: string,
): ConversationFindMatchesState {
  const id = threadId ?? "";
  const segments = useChatStore((s) =>
    open && threadId ? (s.segmentsByThread[threadId] ?? EMPTY_SEGMENTS) : EMPTY_SEGMENTS,
  );
  const ensureThreadHydrated = useChatStore((s) => s.ensureThreadHydrated);
  const matches = useConversationFindStore((s) => s.byThread[id]?.matches ?? EMPTY_MATCHES);
  const activeIndex = useConversationFindStore((s) => s.byThread[id]?.activeIndex ?? -1);
  const setMatches = useConversationFindStore((s) => s.setMatches);
  const storeNext = useConversationFindStore((s) => s.next);
  const storePrev = useConversationFindStore((s) => s.prev);
  const requestReveal = useConversationFindStore((s) => s.requestReveal);
  const clearReveal = useConversationFindStore((s) => s.clearReveal);
  const cacheRef = useRef(createMatchCache());
  const revealedKeyRef = useRef<string | null>(null);
  const revealedNavRef = useRef(0);
  const [navNonce, setNavNonce] = useState(0);

  useEffect(() => {
    cacheRef.current.clear();
    revealedKeyRef.current = null;
    if (!open || !threadId) return;
    void ensureThreadHydrated(threadId).catch((error: unknown) =>
      logger.warn("Conversation find hydration failed:", error),
    );
  }, [ensureThreadHydrated, open, threadId]);

  useEffect(() => {
    if (!open || !threadId) return;
    setMatches(threadId, collectConversationMatches(segments, query, cacheRef.current));
  }, [open, query, segments, setMatches, threadId]);

  const current = activeIndex >= 0 ? matches[activeIndex] : undefined;
  const currentKey = current ? matchKey(current) : null;
  useEffect(() => {
    if (!open || !threadId) return;
    if (!current) {
      revealedKeyRef.current = null;
      clearReveal(threadId);
      return;
    }
    const key = matchKey(current);
    if (key === revealedKeyRef.current && navNonce === revealedNavRef.current) return;
    revealedKeyRef.current = key;
    revealedNavRef.current = navNonce;
    requestReveal(threadId, current.segmentId, current.ordinal);
    // current 由 currentKey 代表；只在当前命中换了或用户主动跳转时定位。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearReveal, currentKey, navNonce, open, requestReveal, threadId]);

  const next = useCallback(() => {
    if (!threadId) return;
    storeNext(threadId);
    setNavNonce((value) => value + 1);
  }, [storeNext, threadId]);
  const prev = useCallback(() => {
    if (!threadId) return;
    storePrev(threadId);
    setNavNonce((value) => value + 1);
  }, [storePrev, threadId]);

  return { matches, activeIndex, next, prev };
}
