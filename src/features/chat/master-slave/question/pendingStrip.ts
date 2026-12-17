/**
 * 输入框上方「待确定」提示条的纯逻辑与会话内状态：来源标题汇总、收起记录（只在内存里）。
 */
import { create } from "zustand";
import type { KnownThreadQuestion } from "./questionApi";
import { THREAD_QUESTION_SOURCE_KIND } from "../../../../platform/threadQuestionCommands";
import { QUESTION_STATUS } from "./constants";

/** 提示条最多列几个来源标题，其余计入 +N。 */
export const PENDING_STRIP_SOURCE_MAX = 3;

export interface PendingSources {
  titles: string[];
  /** 超出上限的来源数。 */
  overflow: number;
}

/**
 * 待答问题的来源标题（去重、按问题顺序）：优先问题里记下的 source_title，
 * 没有时按来源对话取标题。用户自己记的不算来源；本对话 Agent 提的（含提问卡）
 * 记作 `selfTitle`（「本对话」），不传时跳过。
 */
export function pendingSourceTitles(
  questions: readonly KnownThreadQuestion[],
  masterId: string,
  titleOf: (threadId: string) => string,
  max = PENDING_STRIP_SOURCE_MAX,
  selfTitle?: string,
): PendingSources {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const question of questions) {
    if (question.status !== QUESTION_STATUS.PENDING) continue;
    const self = question.source_thread_id === masterId;
    if (self && (question.source_kind === THREAD_QUESTION_SOURCE_KIND.USER || !selfTitle)) continue;
    const title = self
      ? (selfTitle ?? "")
      : (question.source_title ?? "").trim() || titleOf(question.source_thread_id).trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    titles.push(title);
  }
  return { titles: titles.slice(0, max), overflow: Math.max(0, titles.length - max) };
}

interface PendingStripState {
  collapsed: Record<string, boolean>;
  setCollapsed: (masterId: string, collapsed: boolean) => void;
}

/** 收起状态只记在本次会话（内存），重启后恢复展开。 */
export const usePendingStripStore = create<PendingStripState>()((set) => ({
  collapsed: {},
  setCollapsed: (masterId, collapsed) =>
    set((state) => ({ collapsed: { ...state.collapsed, [masterId]: collapsed } })),
}));
