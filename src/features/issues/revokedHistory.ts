/**
 * 被撤回的派任务（Q242 ②）的历史显示：宿主的 `issue_history` 只能追加，撤回前记下的「新建」标题、
 * 备注、提交说明等原文改不掉，所以由前端在详情历史里换成占位文字。
 *
 * 用白名单：只有正文一定不是用户内容的种类照常显示，其余有正文的一律换成占位，
 * 以后宿主新增带正文的种类也默认不露原文。
 */
import type { IssueHistoryEntry } from "../../generated/commands";
import { ENDED_HISTORY_KIND, ENDED_NOTE_SEPARATOR } from "./historyText";

export const REVOKED_HISTORY_TEXT_KEY = "issues.revoked.historyText";

/** 正文只写字段名（宿主 `history_kind::EXTERNAL_EDITED` / `EXTERNAL_OVERRIDDEN`）。 */
const STRUCTURAL_TEXT_KINDS: readonly string[] = ["external_edited", "external_overridden"];

/** 纯函数：撤回后这条历史的正文要不要换成占位。结束类只有 outcome、没有备注时照常显示。 */
export function revokedHistoryHidesText(entry: Pick<IssueHistoryEntry, "kind" | "text">): boolean {
  if (!entry.text) return false;
  if (STRUCTURAL_TEXT_KINDS.includes(entry.kind)) return false;
  if (entry.kind === ENDED_HISTORY_KIND) return entry.text.includes(ENDED_NOTE_SEPARATOR);
  return true;
}
