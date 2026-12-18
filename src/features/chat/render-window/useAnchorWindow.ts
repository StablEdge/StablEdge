import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  anchorPages,
  extendAnchor,
  type AnchorPage,
  type AnchorPages,
  type Direction,
} from "./anchorPages";
import type { ChatSegment } from "../../../entities/chat/types";
import { segmentMatchesAnchor } from "../../../entities/chat/planAnchor";
import { useChatStore } from "../../../stores/chatStore";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { normalizeSettledSegments } from "../../../stores/loadedTurnSettle";
import { legacyView } from "../../conversation-find/findPages";
import {
  useConversationFindStore,
  type ConversationRevealRequest,
} from "../../conversation-find/conversationFindStore";

const LEGACY_RADIUS = 24;

function anchorKey(
  generation: number,
  threadId: string | null,
  request: ConversationRevealRequest | undefined,
  revision: number | undefined,
) {
  return JSON.stringify([
    generation,
    threadId,
    request?.segmentId,
    request?.revision ?? request?.nonce,
    request?.revision,
    revision,
  ]);
}

const NOTICE_MS = 4000;
type Notice = "gone" | "error";
type Hit = {
  key: string;
  data: AnchorPages;
  nonce: number;
  focus?: ChatSegment;
  blocked?: Direction;
};

function legacyKey(row: ChatSegment, ord: number) {
  return { seqNo: row.seqNo, createdAt: row.createdAt, ord };
}

export async function readAnchor(
  threadId: string,
  segmentId: string,
  active: () => boolean,
): Promise<AnchorPage | null> {
  const generation = currentAccountScopeGeneration();
  const window = await invokeCmd(CMD.THREAD_ANCHOR_WINDOW, { threadId, segmentId });
  if (!active() || generation !== currentAccountScopeGeneration()) return null;
  if (window.legacy) {
    const view = await legacyView(threadId, generation, active);
    if (!view) return null;
    const index = view.segments.findIndex(
      (s) =>
        s.id === segmentId ||
        (s.turnId === `legacy-${segmentId}` &&
          (s.segType === "user" || s.segType === "assistant_final")),
    );
    if (index < 0)
      return {
        revision: view.revision,
        segments: [],
        first: null,
        last: null,
        beforeId: null,
        afterId: null,
      };
    const start = Math.max(0, index - LEGACY_RADIUS);
    const end = Math.min(view.segments.length - 1, index + LEGACY_RADIUS);
    return {
      revision: view.revision,
      segments: view.segments.slice(start, end + 1),
      legacyId: view.segments[index].id,
      first: legacyKey(view.segments[start], start),
      last: legacyKey(view.segments[end], end),
      beforeId: view.segments[start - 1]?.id ?? null,
      afterId: view.segments[end + 1]?.id ?? null,
    };
  }
  const segments = window.found
    ? normalizeSettledSegments(threadId, window.segmentsJson).segments
    : [];
  return {
    revision: window.revision,
    segments,
    first: window.first,
    last: window.last,
    beforeId: window.hasBefore ? window.beforeId : null,
    afterId: window.hasAfter ? window.afterId : null,
  };
}

/** 定位窗口只属于当前视图，不修改连续页游标、持久化基线或模型上下文。 */
export function useAnchorWindow(
  threadId: string | null,
  active: boolean,
  request: ConversationRevealRequest | undefined,
  canonical: ChatSegment[],
  page: ChatSegment[] | undefined,
  revision: number | undefined,
) {
  const generation = currentAccountScopeGeneration();
  const target = request?.segmentId;
  const hydrated = useChatStore(
    (s) => !!threadId && Object.hasOwn(s.hydratedRevisionByThread ?? {}, threadId),
  );
  const inMemory = !!target && active && canonical.some((s) => segmentMatchesAnchor(s, target));
  const missing = active && hydrated && !!target && !inMemory;
  const required =
    active &&
    !!target &&
    !hydrated &&
    !inMemory &&
    (!page?.some((s) => segmentMatchesAnchor(s, target)) ||
      (request?.revision !== undefined && revision !== request.revision));
  const [hit, setHit] = useState<Hit>();
  const [notice, setNotice] = useState<Notice>();
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<object | null>(null);
  const viewEpoch = useRef(0);
  // 同一段内切换关键词只需滚动，不再向宿主取相同邻域。无查找版本的一次性定位仍按 nonce 刷新。
  const key = anchorKey(generation, threadId, request, revision);
  const nonce = request?.nonce ?? 0;
  const cached =
    hit?.key === key &&
    !!target &&
    (hit.nonce === nonce || hit.data.rows.some((s) => segmentMatchesAnchor(s, target)));
  useLayoutEffect(() => {
    setLoading(false);
    if (!active || target) setNotice(undefined);
    return () => {
      viewEpoch.current += 1;
      inFlight.current = null;
    };
  }, [active, key, nonce, required, target]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!active && target && generation >= 0) return;
    if (!required || !threadId || !target || generation < 0) {
      if (
        missing &&
        threadId &&
        generation >= 0 &&
        useConversationFindStore.getState().revealByThread[threadId]?.nonce === nonce
      ) {
        setNotice("gone");
        useConversationFindStore.getState().clearReveal(threadId);
      }
      setHit(undefined);
      return;
    }
    if (cached) return;
    setHit(undefined);
    let cancelled = false;
    const epoch = viewEpoch.current;
    const current = () =>
      !cancelled &&
      epoch === viewEpoch.current &&
      generation === currentAccountScopeGeneration() &&
      useConversationFindStore.getState().revealByThread[threadId]?.nonce === request?.nonce &&
      useConversationFindStore.getState().revealByThread[threadId]?.segmentId === target;
    void readAnchor(threadId, target, current)
      .then((window) => {
        if (!current() || !window) return;
        const store = useConversationFindStore.getState();
        if (!window.segments.length) setNotice("gone");
        if (request?.revision !== undefined && window.revision !== request.revision) {
          store.invalidate(threadId);
          return;
        }
        if (window.legacyId && window.legacyId !== target) {
          store.requestReveal(threadId, window.legacyId, request?.ordinal, window.revision);
          // 旧消息 id 已映射到正文段，直接沿用刚取得的邻域，不能为重定向再读一遍全部旧数组。
          const mapped = useConversationFindStore.getState().revealByThread[threadId];
          if (mapped?.segmentId === window.legacyId) {
            setHit({
              key: anchorKey(generation, threadId, mapped, revision),
              data: anchorPages([window]),
              nonce: mapped.nonce,
            });
          }
          return;
        }
        if (!window.segments.some((s) => segmentMatchesAnchor(s, target))) {
          setNotice("gone");
          store.clearReveal(threadId);
          return;
        }
        setHit({ key, data: anchorPages([window]), nonce });
      })
      .catch((error) => {
        if (!current()) return;
        setNotice("error");
        useConversationFindStore.getState().clearReveal(threadId);
        logger.warn("[chat] anchor lookup failed", error);
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    cached,
    generation,
    key,
    missing,
    nonce,
    request?.nonce,
    request?.ordinal,
    request?.revision,
    required,
    revision,
    target,
    threadId,
  ]);

  const visible = required && cached ? hit : undefined;
  // 上下翻页由用户触发；连续尾页的自动补页哨兵不参与，避免定位触发连锁读库。
  async function load(side: Direction) {
    const id = visible?.data[side];
    if (!visible || !threadId || !id || visible.blocked === side || inFlight.current) return;
    const ticket = {};
    inFlight.current = ticket;
    const current = () => {
      const latest = useConversationFindStore.getState().revealByThread[threadId];
      return (
        inFlight.current === ticket &&
        generation === currentAccountScopeGeneration() &&
        latest?.nonce === nonce &&
        latest.segmentId === target
      );
    };
    setLoading(true);
    setNotice(undefined);
    try {
      const next = await readAnchor(threadId, id, current);
      if (!next || !current()) return;
      const merged = extendAnchor(visible.data, side, next);
      if (merged === "changed") {
        // 不能把两个版本拼成一个窗口。查找重扫，普通跳转从原锚点重取。
        const store = useConversationFindStore.getState();
        if (request?.ordinal !== undefined) store.invalidate(threadId);
        else if (target) store.requestReveal(threadId, target);
        setHit(undefined);
        return;
      }
      if (merged === "stalled") {
        logger.warn("[chat] anchor continuation stopped: no progress", { side });
        setHit({ ...visible, blocked: side });
        setNotice(next.segments.length ? "error" : "gone");
        return;
      }
      const focus = next.segments.find((s) => s.id === id);
      setHit({ key, data: merged, nonce, focus });
    } catch (error) {
      if (!current()) return;
      setNotice("error");
      logger.warn("[chat] anchor continuation failed", error);
    } finally {
      if (inFlight.current === ticket) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }
  return {
    // 在首个锚点响应返回前也暂停尾页自动加载，避免快速跳转触发无关的连续补页。
    detached: required,
    rows: visible?.data.rows,
    notice,
    loading,
    before: !!visible?.data.before && visible.blocked !== "before",
    after: !!visible?.data.after && visible.blocked !== "after",
    focus: visible?.nonce === nonce ? visible.focus : undefined,
    load,
  };
}

export type AnchorNavigation = ReturnType<typeof useAnchorWindow>;
