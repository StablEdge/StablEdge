/**
 * 变更历史正文的展示换算。「结束」历史正文是宿主写的 `<outcome>` 或 `<outcome>\n<备注>`
 * （`src-tauri/src/issues/lifecycle.rs` 的 `ended_history_text`），这里拆成结果名与备注。
 */
import type { IssueHistoryEntry, Outcome } from "../../generated/commands";

/** 宿主「结束」历史的种类（`history_kind::ENDED`）。 */
export const ENDED_HISTORY_KIND = "ended";
/** outcome 与备注之间的分隔符，同宿主 `ENDED_NOTE_SEPARATOR`。 */
export const ENDED_NOTE_SEPARATOR = "\n";
/** 正文各段之间的显示分隔（「结束 · 已完成 · 备注」）。 */
export const HISTORY_TEXT_JOINER = " · ";

/** 用 Record 让新增 Outcome 时编译期提醒补齐。 */
const OUTCOME_KEYS: Readonly<Record<Outcome, true>> = {
  completed: true,
  merged: true,
  closed: true,
  dropped: true,
  cancelled: true,
};

export function isOutcome(value: string): value is Outcome {
  return Object.prototype.hasOwnProperty.call(OUTCOME_KEYS, value);
}

/** 结束类正文拆出的 outcome 与备注；不是结束类、或开头不是合法 outcome 时为 null。 */
function endedParts(
  entry: Pick<IssueHistoryEntry, "kind" | "text">,
): { outcome: Outcome; note: string } | null {
  if (entry.kind !== ENDED_HISTORY_KIND) return null;
  const cut = entry.text.indexOf(ENDED_NOTE_SEPARATOR);
  const head = cut < 0 ? entry.text : entry.text.slice(0, cut);
  if (!isOutcome(head)) return null;
  const note = cut < 0 ? "" : entry.text.slice(cut + ENDED_NOTE_SEPARATOR.length).trim();
  return { outcome: head, note };
}

/**
 * {@link historyTextParts} 的第一段是不是结果名（结束类且开头是合法 outcome）。时间线把结果名接在
 * 种类后面（「结束 · 已完成」），其余正文另起一段。
 */
export function hasOutcomeHead(entry: Pick<IssueHistoryEntry, "kind" | "text">): boolean {
  return endedParts(entry) !== null;
}

/**
 * 历史条目「种类」之后要显示的正文段。结束类：合法 outcome 换成 `outcomeLabel`，备注追加在后；
 * 其余种类与不认识的正文原样显示。
 */
export function historyTextParts(
  entry: Pick<IssueHistoryEntry, "kind" | "text">,
  outcomeLabel: (outcome: Outcome) => string,
): string[] {
  if (!entry.text) return [];
  const ended = endedParts(entry);
  if (!ended) return [entry.text];
  return ended.note ? [outcomeLabel(ended.outcome), ended.note] : [outcomeLabel(ended.outcome)];
}
