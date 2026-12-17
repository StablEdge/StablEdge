/**
 * 收起成小球后的回复提示条：岛对话有新回复（一轮结束）或出现需要用户处理的确认 / 提问时，
 * 从小球旁边滑出一条短提示；点它展开胶囊，超时自动缩回。
 *
 * 判据全部来自 `chatStore`：本轮流式结束 = `streamingByThread[threadId]` 由真变假；
 * 待处理 = `tool_permission` 段 `status === "pending"`、`ask_question` 段还没回答也没过期
 * （与 `islandStatus.ts` 的 attention 同一套口径）。提示条只在胶囊没开时出现——胶囊开着
 * 时用户直接看得到内容，弹提示是噪音。
 *
 * 摆哪一侧由宿主按工作区算（`geometry::place_hint` → `WindowFormState.hintSide`）：默认在小球
 * 左边，小球贴屏幕左边缘放不下时改到右边。
 */
import { useEffect, useState } from "react";
import type { ChatSegment } from "../../entities/chat/segmentTypes";
import { useChatStore } from "../../stores/chatStore";
import { expandIsland, setIslandLayout } from "./islandController";
import { useIslandStore, type IslandLayout } from "./islandStore";

/** 提示条自动缩回的时长；到点后窗口恢复成球大小。 */
export const ISLAND_HINT_TIMEOUT_MS = 8000;
/** 提示条正文最多显示多少字符（一行放得下的量）。 */
export const ISLAND_HINT_MAX_CHARS = 48;
/** 回复提示的 key 里取多少个字符区分内容。 */
const REPLY_KEY_CHARS = 8;

export type IslandHintKind = "reply" | "attention";

export interface IslandHint {
  kind: IslandHintKind;
  /** 一行短内容；可能为空（此时只显示类型标签）。 */
  text: string;
  /** 稳定标识：内容变化即视为新提示（重启计时）。 */
  key: string;
}

/** 把一段正文压成提示条上的一行。 */
export function summarizeHintText(raw: string, maxChars = ISLAND_HINT_MAX_CHARS): string {
  const line = raw.replace(/\s+/g, " ").trim();
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars)}…`;
}

function firstString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return "";
}

/**
 * 最近一条助手最终回复的摘要；没有则空串。
 *
 * `turnId` 给定时只看这一轮：中止 / 出错的一轮没有 final，不能拿上一轮的回复充当「新回复」。
 */
export function latestReplyText(segments: readonly ChatSegment[], turnId?: string): string {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    if (turnId !== undefined && segment.turnId !== turnId) continue;
    if (segment.segType === "assistant_final" && segment.content.trim()) {
      return summarizeHintText(segment.content);
    }
  }
  return "";
}

/** 最近一条等待用户处理的确认 / 提问（与 `hasPendingUserAction` 同一口径）。 */
export function findPendingAction(segments: readonly ChatSegment[]): IslandHint | null {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i];
    const meta = segment.metadata ?? {};
    if (segment.segType === "tool_permission" && meta.status === "pending") {
      return {
        kind: "attention",
        text: summarizeHintText(firstString(meta.toolName, segment.toolName, meta.name)),
        key: `permission:${segment.id}`,
      };
    }
    if (segment.segType === "ask_question" && meta.answer === undefined && !meta.answerExpired) {
      return {
        kind: "attention",
        text: summarizeHintText(firstString(meta.question, segment.content)),
        key: `question:${segment.id}`,
      };
    }
  }
  return null;
}

/**
 * 收起状态下盯岛对话：一轮结束 / 出现待处理项就给出提示，`ISLAND_HINT_TIMEOUT_MS` 后清掉。
 *
 * 返回当前提示；窗口几何由本 hook 负责（`orb` ↔ `hint`），调用方只按返回值为空与否渲染。
 */
export function useIslandHintBar(layout: IslandLayout, threadId: string | null): IslandHint | null {
  const [hint, setHint] = useState<IslandHint | null>(null);

  useEffect(() => {
    if (!threadId) return undefined;
    // 基线：进岛时历史里躺着的旧待处理项不算「新事件」，不弹提示。
    let seenPendingKey = findPendingAction(
      useChatStore.getState().segmentsByThread[threadId] ?? [],
    )?.key;
    return useChatStore.subscribe((state, prev) => {
      if (useIslandStore.getState().layout === "capsule") return;
      const segments = state.segmentsByThread[threadId] ?? [];
      const streaming = !!state.streamingByThread[threadId];
      const wasStreaming = !!prev.streamingByThread[threadId];
      if (wasStreaming && !streaming) {
        // 本轮 = 最后一段所属的那一轮；没有本轮 final（中止 / 出错）就不弹「新回复」。
        const reply = latestReplyText(segments, segments.at(-1)?.turnId);
        if (reply) {
          setHint({
            kind: "reply",
            text: reply,
            key: `reply:${segments.length}:${reply.slice(0, REPLY_KEY_CHARS)}`,
          });
          return;
        }
      }
      const pending = findPendingAction(segments);
      if (pending && pending.key !== seenPendingKey) {
        seenPendingKey = pending.key;
        setHint(pending);
      }
    });
  }, [threadId]);

  // 胶囊一展开，提示就不再需要（用户已经在看内容了）。
  useEffect(() => {
    if (layout === "capsule") setHint(null);
  }, [layout]);

  useEffect(() => {
    if (!hint) return undefined;
    const timer = setTimeout(() => setHint(null), ISLAND_HINT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [hint]);

  // 提示条要占窗口宽度：有提示时撑成 hint 布局，没有就回到小球。切换中被打断的话，
  // 等 `transitioning` 落地再补一次，别让提示静默丢掉。
  useEffect(() => {
    const apply = () => {
      const island = useIslandStore.getState();
      if (island.form !== "island" || island.transitioning) return;
      if (hint && island.layout === "orb") void setIslandLayout("hint");
      else if (!hint && island.layout === "hint") void setIslandLayout("orb");
    };
    apply();
    return useIslandStore.subscribe((state, prev) => {
      if (prev.transitioning && !state.transitioning) apply();
    });
  }, [hint]);

  return hint;
}

/** 提示条的点击动作：展开胶囊（与点小球一致）。 */
export function openIslandFromHint(): void {
  void expandIsland();
}
