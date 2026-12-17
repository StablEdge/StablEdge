import type { ChatSegment } from "../../entities/chat";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_VIEW_ID_ATTR } from "../chat/composerInsert";
import {
  EXCERPT_CONTEXT_CHARS,
  collapseWhitespace,
  excerptBody,
  type ExcerptReference,
} from "./excerptReference";

const TURN_ATTR = "data-turn-id";

export interface CapturedExcerpt {
  ref: ExcerptReference;
  text: string;
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

function turnSegments(threadId: string): ChatSegment[] {
  const state = useChatStore.getState();
  return state.segmentsByThread[threadId] ?? state.renderPagesByThread[threadId]?.segments ?? [];
}

/** 回合 DOM → 它在 recall 里可见的分段（用户段 / 助手最终回答段）。 */
function visibleSegmentIds(segments: ChatSegment[], turnEls: Element[]): string[] {
  const ids: string[] = [];
  for (const el of turnEls) {
    const turnId = el.getAttribute(TURN_ATTR);
    const isUser = el.getAttribute("data-anchor-role") === "user";
    for (const segment of segments) {
      if (segment.turnId !== turnId) continue;
      const visible = isUser ? segment.segType === "user" : segment.segType === "assistant_final";
      if (visible && !ids.includes(segment.id)) ids.push(segment.id);
    }
  }
  return ids;
}

function textBetween(start: [Node, number], end: [Node, number]): string {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return collapseWhitespace(range.toString());
}

/** 当前选区若落在某个对话视图的消息里，取出它指向的对话、分段与前后文。 */
export function captureExcerpt(
  selection: Selection | null = window.getSelection(),
): CapturedExcerpt | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString();
  if (!text.trim()) return null;
  const range = selection.getRangeAt(0);
  const view =
    elementOf(range.commonAncestorContainer)?.closest(`[${THREAD_VIEW_ID_ATTR}]`) ??
    elementOf(range.startContainer)?.closest(`[${THREAD_VIEW_ID_ATTR}]`);
  const threadId = view?.getAttribute(THREAD_VIEW_ID_ATTR);
  if (!view || !threadId) return null;

  const turnEls = Array.from(view.querySelectorAll(`[${TURN_ATTR}]`)).filter((el) =>
    range.intersectsNode(el),
  );
  const first = turnEls[0];
  const last = turnEls[turnEls.length - 1];
  const before = first
    ? textBetween([first, 0], [range.startContainer, range.startOffset]).slice(
        -EXCERPT_CONTEXT_CHARS,
      )
    : "";
  const after = last
    ? textBetween([range.endContainer, range.endOffset], [last, last.childNodes.length]).slice(
        0,
        EXCERPT_CONTEXT_CHARS,
      )
    : "";
  const thread = useChatStore.getState().threads.find((t) => t.id === threadId);
  return {
    text,
    ref: {
      title: thread?.title ?? "",
      threadId,
      segmentIds: visibleSegmentIds(turnSegments(threadId), turnEls),
      turnCount: Math.max(1, new Set(turnEls.map((el) => el.getAttribute(TURN_ATTR))).size),
      chars: text.trim().length,
      text: excerptBody(text),
      before,
      after,
    },
  };
}
