/**
 * 详情时间线的纯逻辑（待办历史 F2）：哪些是过程记录、节点什么色、实心还是空心、先画几条、哪些正文要折叠。
 * 历史本身是宿主给的 `issue_history`（新的在前），这里不改顺序。
 */
import type { IssueHistoryEntry } from "../../../generated/commands";
import { isOutcome } from "../historyText";
import { HISTORY_ACTOR } from "./detailConstants";
import {
  COLLEAGUE_STATUS_SEPARATOR,
  ENDED_KIND,
  HOST_ACTOR,
  PROCESS_HISTORY_KINDS,
  STATUS_HISTORY_KIND,
  SUCCESS_COLLEAGUE_STATUSES,
  SUCCESS_HISTORY_KINDS,
  SUCCESS_OUTCOMES,
  TIMELINE_FOLD_CHARS,
  TIMELINE_LINE_BREAK,
  TIMELINE_PAGE,
  WARNING_COLLEAGUE_STATUSES,
  WARNING_HISTORY_KINDS,
  type TimelineMode,
  type TimelineTone,
} from "./timelineConstants";

type Entry = Pick<IssueHistoryEntry, "actor" | "kind" | "text">;

/** 过程记录：补充、提问回答、外部同步这些，以及 Agent 写的执行进展。 */
export function isProcessEntry(entry: Entry): boolean {
  if (PROCESS_HISTORY_KINDS.has(entry.kind)) return true;
  return entry.kind === STATUS_HISTORY_KIND && entry.actor.startsWith(HISTORY_ACTOR.agentPrefix);
}

/** 正文开头的同事状态名（`declined：原因` → `declined`）。 */
function headWord(text: string): string {
  const cut = text.indexOf(COLLEAGUE_STATUS_SEPARATOR);
  return (cut < 0 ? text : text.slice(0, cut)).trim();
}

/** 结束类正文第一行是结局。 */
function endedOutcome(text: string) {
  const head = text.split(TIMELINE_LINE_BREAK, 1)[0] ?? "";
  return isOutcome(head) ? head : null;
}

export function entryTone(entry: Entry): TimelineTone {
  if (isProcessEntry(entry)) return "neutral";
  if (SUCCESS_HISTORY_KINDS.has(entry.kind)) return "success";
  if (WARNING_HISTORY_KINDS.has(entry.kind)) return "warning";
  if (entry.kind === ENDED_KIND) {
    const outcome = endedOutcome(entry.text);
    return outcome && SUCCESS_OUTCOMES.has(outcome) ? "success" : "neutral";
  }
  if (entry.kind === STATUS_HISTORY_KIND) {
    const status = headWord(entry.text);
    if (SUCCESS_COLLEAGUE_STATUSES.has(status)) return "success";
    if (WARNING_COLLEAGUE_STATUSES.has(status)) return "warning";
  }
  return "info";
}

/** 自己做的（含宿主记的）画实心圆，别人（同事、Agent、外部平台）做的画空心圆。 */
export function isOwnEntry(entry: Pick<Entry, "actor">): boolean {
  return entry.actor === HISTORY_ACTOR.self || entry.actor === HOST_ACTOR;
}

export function timelineEntries<E extends Entry>(
  history: readonly E[],
  mode: TimelineMode,
): readonly E[] {
  return mode === "all" ? history : history.filter((entry) => !isProcessEntry(entry));
}

/** 先画几条：至少一页；定位的那条在后面时一直画到它为止。 */
export function shownCount(
  entries: readonly Pick<IssueHistoryEntry, "id">[],
  pages: number,
  anchorId: string | null,
): number {
  const base = Math.min(entries.length, pages * TIMELINE_PAGE);
  if (anchorId === null) return base;
  const at = entries.findIndex((entry) => entry.id === anchorId);
  return at < 0 ? base : Math.max(base, at + 1);
}

/** 长正文先折两行。 */
export function isFoldable(text: string): boolean {
  return text.length > TIMELINE_FOLD_CHARS || text.includes(TIMELINE_LINE_BREAK);
}
