/** 行内就地执行的操作调哪个现有任务命令（列表行与看板卡片共用）。 */
import type { IssueRecord } from "../../../generated/commands";
import { useIssuesStore } from "../issuesStore";
import { COMPLETE_OUTCOME, type RowActionKey } from "./rowActions";

export function runInline(action: RowActionKey, issue: IssueRecord): Promise<void> {
  const store = useIssuesStore.getState();
  switch (action) {
    case "deny":
      return store.decideEscalation(issue.id, false);
    case "retry":
      return store.retryDelivery(issue.id);
    case "complete":
      return store.close(issue.id, COMPLETE_OUTCOME, "");
    case "resume":
      return store.resume(issue.id, "");
    default:
      return Promise.resolve();
  }
}
