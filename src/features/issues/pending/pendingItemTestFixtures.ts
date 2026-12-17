/**
 * 「待接受」统一条目的样例（仅测试引用）。和宿主共用的金样在
 * `src-tauri/tests/fixtures/issue_pending_item_cases.json`。
 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { offerDeeplink } from "../colleague/pendingOffers";
import { assignedOutIssue } from "../colleague/receivedTestFixtures";
import { COLLEAGUE_TASK_STATUS } from "../colleague/taskActionConstants";
import { COLLEAGUE_SOURCE } from "../intake/constants";
import { intakeItem } from "../intake/intakeTestFixtures";
import { pendingKey, type PendingItem } from "./pendingItem";
import {
  INTAKE_DECIDED_BY_AUTO,
  INTAKE_STATE_ACCEPTED,
  PENDING_AUTO_REASON,
  PENDING_FROM_KIND,
  PENDING_SOURCE,
  PENDING_STATE,
} from "./pendingItemConstants";

/** 样例里的「现在」。 */
export const PENDING_NOW = 1_795_000_000_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const PENDING_COLLEAGUE_UUID = "u-li";
export const PENDING_COLLEAGUE_NAME = "李然";

/** 同事在回复里请我的 Agent 做事：带请求 id，宿主不许交给 Agent。 */
export function colleagueRequestIntake(overrides: Partial<IntakeItem> = {}): IntakeItem {
  return intakeItem({
    id: "in-req",
    source: COLLEAGUE_SOURCE,
    link: offerDeeplink("s-req"),
    actor: PENDING_COLLEAGUE_UUID,
    actorDisplay: PENDING_COLLEAGUE_NAME,
    title: "核对报价单",
    handoffAllowed: false,
    ...overrides,
  });
}

/** 收到的转发点了「加入待办」。 */
export function colleagueShareIntake(overrides: Partial<IntakeItem> = {}): IntakeItem {
  return intakeItem({
    id: "in-share",
    source: COLLEAGUE_SOURCE,
    link: offerDeeplink("s-share"),
    actor: PENDING_COLLEAGUE_UUID,
    actorDisplay: PENDING_COLLEAGUE_NAME,
    title: "看一下客户反馈",
    handoffAllowed: true,
    ...overrides,
  });
}

/** 命中待接入规则、宿主已经建成任务的单；默认是一小时前自动接收的。 */
export function autoAcceptedIntake(overrides: Partial<IntakeItem> = {}): IntakeItem {
  const decidedAt = PENDING_NOW - HOUR_MS;
  return intakeItem({
    id: "in-auto",
    state: INTAKE_STATE_ACCEPTED,
    decidedBy: INTAKE_DECIDED_BY_AUTO,
    decidedAt,
    issueId: "iss-auto",
    createdAt: decidedAt - MINUTE_MS,
    ...overrides,
  });
}

/** 我派给同事、被拒绝后宿主把负责人改回我自己的任务。 */
export function declinedBackIssue(id = "iss-declined"): IssueRecord {
  return { ...assignedOutIssue(COLLEAGUE_TASK_STATUS.declined), id, assigneeKind: "self" };
}

/** 一条等我处理的条目；默认是同事派来的任务。 */
export function pendingItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return {
    key: pendingKey(PENDING_SOURCE.colleagueTask, "share-1"),
    source: PENDING_SOURCE.colleagueTask,
    ref: { shareUuid: "share-1" },
    title: "整理发版清单",
    from: {
      kind: PENDING_FROM_KIND.colleague,
      uuid: PENDING_COLLEAGUE_UUID,
      display: PENDING_COLLEAGUE_NAME,
    },
    createdAt: PENDING_NOW - HOUR_MS,
    dueAt: null,
    state: PENDING_STATE.pending,
    ...overrides,
  };
}

/** 一条已自动接收的条目（外部来源，宿主已建任务 `iss-auto`）。 */
export function autoAcceptedItem(overrides: Partial<PendingItem> = {}): PendingItem {
  return pendingItem({
    key: pendingKey(PENDING_SOURCE.external, "in-auto"),
    source: PENDING_SOURCE.external,
    ref: { intakeId: "in-auto" },
    title: "登录页白屏",
    from: { kind: PENDING_FROM_KIND.external, display: "octocat" },
    state: PENDING_STATE.autoAccepted,
    autoReason: PENDING_AUTO_REASON.intakeRule,
    issueId: "iss-auto",
    ...overrides,
  });
}
