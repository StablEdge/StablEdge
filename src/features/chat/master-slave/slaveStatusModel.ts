/**
 * 从对话状态列表的纯排序：「待确定」分段的状态块与标签栏从对话下拉共用。
 */
import { LINK_DOT_PRIORITY, LINK_DOT_TONE, type LinkDotTone } from "./constants";

export interface SlaveStatusRow {
  id: string;
  tone: LinkDotTone;
  /** 该从对话提出、还等你确定的问题数。 */
  pending: number;
}

/** 按状态优先级排序（出错最前，其次等你确定、运行中、空闲），同级保持从对话顺序。 */
export function sortByTone<R extends Pick<SlaveStatusRow, "tone">>(rows: readonly R[]): R[] {
  return [...rows].sort((a, b) => LINK_DOT_PRIORITY[a.tone] - LINK_DOT_PRIORITY[b.tone]);
}

/** 下拉排序：有待确定的排最前（多的在前），其次按状态优先级，同级保持从对话顺序。 */
export function sortForMenu<R extends SlaveStatusRow>(rows: readonly R[]): R[] {
  return [...rows].sort((a, b) => {
    const byPending = Number(b.pending > 0) - Number(a.pending > 0);
    if (byPending !== 0) return byPending;
    if (a.pending !== b.pending) return b.pending - a.pending;
    return LINK_DOT_PRIORITY[a.tone] - LINK_DOT_PRIORITY[b.tone];
  });
}

/** 状态块：非空闲的逐行列出，空闲的折叠成一行。 */
export function splitIdle<R extends Pick<SlaveStatusRow, "tone">>(
  rows: readonly R[],
): { active: R[]; idle: R[] } {
  const sorted = sortByTone(rows);
  return {
    active: sorted.filter((row) => row.tone !== LINK_DOT_TONE.IDLE),
    idle: sorted.filter((row) => row.tone === LINK_DOT_TONE.IDLE),
  };
}

/** 各来源对话还在等你确定的问题数。 */
export function pendingBySource(
  questions: readonly { status: string; source_thread_id: string }[],
  pendingStatus: string,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const question of questions) {
    if (question.status !== pendingStatus) continue;
    out[question.source_thread_id] = (out[question.source_thread_id] ?? 0) + 1;
  }
  return out;
}
