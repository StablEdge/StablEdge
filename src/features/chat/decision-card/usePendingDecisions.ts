import { useMemo } from "react";
import type { ChatSegment } from "../../../entities/chat/types";
import { isSubagentThreadId } from "../../../entities/chat/workerTypes";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import { useChatStore } from "../../../stores/chatStore";
import type { KnownThreadQuestion } from "../master-slave/question/questionApi";
import { useQuestionStore } from "../master-slave/question/questionStore";
import { useQuestionTableOwner } from "../master-slave/question/useQuestionTableOwner";
import {
  questionDecisions,
  threadSegmentDecisions,
  type DecisionSegmentResolver,
  type PendingDecision,
} from "./pendingDecisionModel";

/** 数据从哪来：主对话读宿主问题表，其余对话读本对话的消息段。 */
export type PendingDecisionSource = "table" | "thread";

export interface PendingDecisions {
  /** 提醒条记在谁名下（收起状态、占位都按它记）：主对话或当前对话自己。 */
  ownerId: string;
  source: PendingDecisionSource;
  /** 状态标签上的件数：主对话用宿主的待答数（含普通问题），其余对话就是卡数。 */
  count: number;
  /** 可依次定位的条目，越早越靠前。 */
  decisions: readonly PendingDecision[];
}

const EMPTY_QUESTIONS: readonly KnownThreadQuestion[] = [];
const EMPTY_SEGMENTS: readonly ChatSegment[] = [];

/**
 * 当前对话「等你确定」的事（统一卡片方案 §2a）：主对话与普通对话共用这一个接口。
 * 子代理线程和没有对话时返回 null；有对话但没有待处理时返回 count 为 0 的结果。
 * `resolve` 从卡片注册表取卡的标题与摘要，须是稳定引用（模块级函数）。
 */
export function usePendingDecisions(
  threadId: string | null,
  resolve?: DecisionSegmentResolver,
): PendingDecisions | null {
  const master = useQuestionTableOwner(threadId);
  const own = !master && threadId && !isSubagentThreadId(threadId) ? threadId : null;
  const questions = useQuestionStore((s) =>
    master ? (s.byMaster[master]?.questions ?? EMPTY_QUESTIONS) : EMPTY_QUESTIONS,
  );
  const pendingCount = useQuestionStore((s) =>
    master ? (s.byMaster[master]?.pendingCount ?? 0) : 0,
  );
  const live = useChatStore((s) =>
    own ? (s.segmentsByThread[own] ?? EMPTY_SEGMENTS) : EMPTY_SEGMENTS,
  );
  const paged = useChatStore((s) =>
    own ? (s.renderPagesByThread?.[own]?.segments ?? EMPTY_SEGMENTS) : EMPTY_SEGMENTS,
  );
  // 限时设置读到或变了，按新设置重判确认卡是否已过截止时间。
  const timeoutSettings = useCardTimeoutStore((s) => s);

  return useMemo<PendingDecisions | null>(() => {
    if (master) {
      return {
        ownerId: master,
        source: "table",
        count: pendingCount,
        decisions: questionDecisions(master, questions),
      };
    }
    if (!own) return null;
    // 实时流在前：同一段两边都有时以实时流的最新状态为准。
    const decisions = threadSegmentDecisions(live, paged, resolve, timeoutSettings);
    return { ownerId: own, source: "thread", count: decisions.length, decisions };
  }, [master, own, questions, pendingCount, live, paged, resolve, timeoutSettings]);
}
