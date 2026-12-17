/** 同事派给我的任务样例（仅测试引用）：宿主派生状态一直是 idle，派任务状态在 `colleague` 里。 */
import type { IssueRecord } from "../../../generated/commands";
import { issueRecord } from "../issueTestFixtures";

export function receivedIssue(
  taskStatus: string,
  startedAt: number | null = null,
  overrides: Partial<IssueRecord> = {},
): IssueRecord {
  return {
    ...issueRecord({
      id: "rcv-1",
      assigneeKind: "self",
      assigneeThreadId: null,
      status: "idle",
      activity: "idle",
      ...overrides,
    }),
    colleague: {
      shareUuid: "share-1",
      requestId: "req-1",
      role: "assignee",
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status: taskStatus,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      startedAt,
    },
  } as IssueRecord;
}

/** 我派给同事的（本机角色 assigner）。 */
export function assignedOutIssue(taskStatus: string): IssueRecord {
  const base = receivedIssue(taskStatus);
  return {
    ...base,
    assigneeKind: "colleague",
    colleague: { ...base.colleague, role: "assigner" },
  } as unknown as IssueRecord;
}
