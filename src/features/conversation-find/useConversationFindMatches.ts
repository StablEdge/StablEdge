/**
 * 查找打开期间按对话全部 segment 计算命中，并把当前命中变成定位请求。
 *
 * 命中按 segment 原文算（渲染窗口没挂载的轮次也计入总数）；流式时只重扫在写的那段
 * （见 ConversationMatchCache）。当前命中按（段, 段内序号）保持，只有它真的换了
 * 或用户主动跳转时才发定位请求，新内容进来不会把视口拽走。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { currentAccountScopeGeneration } from "../../platform/accountScope";
import { findPages, mergeFindHits } from "./findPages";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useConversationFindStore, type ConversationFindMatch } from "./conversationFindStore";
import { collectConversationMatches, createMatchCache, matchKey } from "./matchConversation";

const FIND_DEBOUNCE_MS = 160;
const EMPTY_SEGMENTS: never[] = [];
const EMPTY_MATCHES: ConversationFindMatch[] = [];

export interface ConversationFindMatchesState {
  matches: ConversationFindMatch[];
  activeIndex: number;
  status: "loading" | "error" | null;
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
  const generation = currentAccountScopeGeneration();
  const pageRevision = useChatStore((s) =>
    open ? s.renderPagesByThread?.[id]?.revision : undefined,
  );
  const complete = useChatStore((s) => open && Object.hasOwn(s.hydratedRevisionByThread ?? {}, id));
  const stale = useConversationFindStore((s) => s.byThread[id]?.staleNonce ?? 0);
  const [status, setStatus] = useState<ConversationFindMatchesState["status"]>(null);
  const key = JSON.stringify([generation, id, query, pageRevision, stale, complete, open]);
  const [result, setResult] = useState<{
    key: string;
    hits: Awaited<ReturnType<typeof findPages>>;
  }>();
  const remote = result?.key === key ? result.hits : null;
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
    setResult(undefined);
    setStatus(null);
    if (!open || !threadId || complete || !query.trim() || generation < 0) return;
    let cancelled = false;
    const active = () => !cancelled && generation === currentAccountScopeGeneration();
    setStatus("loading");
    const timer = setTimeout(() => {
      void findPages(threadId, generation, query, active)
        .then((hits) => {
          if (!active()) return;
          setResult({ key, hits });
          setStatus(null);
        })
        .catch((error) => {
          if (!active()) return;
          setStatus("error");
          logger.warn("Conversation find failed:", error);
        });
    }, FIND_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [complete, generation, key, open, query, threadId]);

  useEffect(() => {
    if (!open || !threadId) return;
    // 切回仍在查找的对话时，临时空结果不能清除用户选中的第 N 个命中。
    const prior = useConversationFindStore.getState().byThread[threadId];
    if (
      !complete &&
      !remote &&
      prior?.query === query &&
      prior.matches[prior.activeIndex]?.revision !== undefined
    ) {
      if (status === "error") setMatches(threadId, []);
      return;
    }
    const found =
      !complete && remote
        ? mergeFindHits(remote, segments, query)
        : collectConversationMatches(segments, query, cacheRef.current);
    setMatches(threadId, found);
  }, [complete, open, query, remote, segments, setMatches, status, threadId]);

  const current = activeIndex >= 0 ? matches[activeIndex] : undefined;
  const currentKey = current ? `${matchKey(current)}:${current.revision ?? "live"}` : null;
  useEffect(() => {
    if (!open || !threadId) return;
    if (!current) {
      revealedKeyRef.current = null;
      clearReveal(threadId);
      return;
    }
    if (current.revision !== undefined && !remote) return;
    if (currentKey === revealedKeyRef.current && navNonce === revealedNavRef.current) return;
    revealedKeyRef.current = currentKey;
    revealedNavRef.current = navNonce;
    requestReveal(threadId, current.segmentId, current.ordinal, current.revision);
    // current 由 currentKey 代表；只在当前命中换了或用户主动跳转时定位。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearReveal, currentKey, navNonce, open, remote, requestReveal, threadId]);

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

  return { matches, activeIndex, next, prev, status };
}
