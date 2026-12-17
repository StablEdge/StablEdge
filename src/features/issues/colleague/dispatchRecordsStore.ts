/**
 * 派出记录（待办历史 F3b）：宿主 `issue_dispatch_records(null)` 一次给全部任务的（新的在前，有上限）。
 * 「已结束 · 派出未成」和详情右栏「派出记录」共用这一份。
 *
 * 什么时候重读：进待办页、任务列表变了（`useIssueListPage`）、打开的详情历史条数变了（`IssueDetailPanel`）。
 * 失败时保留上次的，安静降级；换号后发起时作用域已过期的结果直接丢掉。回来的不是记录数组时不收。
 */
import { create } from "zustand";
import type { IssueDispatchRecord } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";

interface DispatchRecordsState {
  records: readonly IssueDispatchRecord[];
  refresh: () => Promise<void>;
}

const NO_RECORDS: readonly IssueDispatchRecord[] = [];

function isRecord(value: unknown): value is IssueDispatchRecord {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<IssueDispatchRecord>;
  return (
    typeof item.issueId === "string" &&
    typeof item.anchorHistoryId === "string" &&
    typeof item.outcome === "string" &&
    typeof item.dispatchedAt === "number"
  );
}

export const useDispatchRecordsStore = create<DispatchRecordsState>()((set) => ({
  records: NO_RECORDS,
  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const list: unknown = await invokeCmd(CMD.ISSUE_DISPATCH_RECORDS, { issueId: null });
      if (!isCurrentAccountScopeGeneration(generation) || !Array.isArray(list)) return;
      set({ records: list.filter(isRecord) });
    } catch (error) {
      logger.warn("[issues] dispatch records load failed", error);
    }
  },
}));

/** 某条任务的派出记录（新的在前，同宿主顺序）。 */
export function recordsOfIssue(
  records: readonly IssueDispatchRecord[],
  issueId: string,
): IssueDispatchRecord[] {
  return records.filter((record) => record.issueId === issueId);
}
