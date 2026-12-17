/**
 * 被拒绝退回的任务并进「待接受」（用户 11-19 定）：我派给同事、对方拒绝后回到我手上的任务，列表和看板不再
 * 单列「被拒绝」，行并在「待接受」里、计入件数，行上只给「处理」（打开任务详情）。已自动接收的单
 *（静默执行的结果）照旧只展示、不计件数。消息中心待办仍按「被拒绝」这一类分，
 * 见 `colleague/assignerStatus.test.ts`。
 */
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import {
  boardColumns,
  boardOrder,
  columnOfRow,
  columnRows,
  isDraggable,
  moveVerdict,
} from "../board/boardLogic";
import { NEEDS_SECTIONS } from "../board/constants";
import { SENT_HINT_PREFIX } from "../colleague/assignerStatus";
import { pendingOffer } from "../colleague/pendingOfferTestFixtures";
import { intakeItem, intakeListing } from "../intake/intakeTestFixtures";
import { notifyPendingCount } from "../intake/notifyQuiet";
import { issueRecord } from "../issueTestFixtures";
import { pendingDecisionCount, pendingItemsOf } from "../pending/pendingItem";
import {
  autoAcceptedIntake,
  declinedBackIssue,
  PENDING_NOW,
} from "../pending/pendingItemTestFixtures";
import { quickGroups } from "../quick/quickPanelLogic";
import { todoCount } from "../quick/todoCount";
import { ISSUE_LIST_GROUPS } from "./constants";
import { DECLINED_BACK_KEY } from "./declinedBackConstants";
import {
  buildRows,
  groupRows,
  isDeclinedBackRow,
  issueGroupKey,
  issueRow,
  viewCounts,
  type IssueListRow,
} from "./groupRows";
import {
  canComplete,
  opensDetail,
  primaryRowAction,
  rowActionLabelKey,
  rowActionsOf,
  rowEditable,
} from "./rowActions";
import { rowHintOf } from "./rowColumns";

const REASON = "这周排不开";
const DECLINED = declinedBackIssue();
const PENDING = intakeItem({ id: "in-1" });
const AUTO = autoAcceptedIntake();
const OFFER = pendingOffer();
const REVIEW = issueRecord({ id: "rev", status: "awaiting_review" });
const SELF_TODO = issueRecord({
  id: "mine",
  status: "idle",
  assigneeKind: "self",
  assigneeThreadId: null,
});

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

function withReason(issue: IssueRecord, reason: string | null): IssueRecord {
  return { ...issue, colleague: issue.colleague && { ...issue.colleague, reason } };
}

function intakeGroupOf(rows: readonly IssueListRow[]) {
  return groupRows(rows, "overview").find((group) => group.key === "intake")!;
}

describe("被拒绝退回的任务并进「待接受」：归组与件数", () => {
  // 原断言：行排在派来的任务和待接入之后（[OFFER, PENDING, DECLINED]）。用户 11-19 定这一组
  // 不分种类、统一按等待时间排，等得最久的在最前：样例里这条任务被拒绝得最早（statusAt 1），
  // 所以排到最前。排序的细节见 `waitOrder.test.ts`。
  it("列表没有「被拒绝」这一组，行并在「待接受」里，和别的行一起按等待时间排", () => {
    const groups = groupRows(buildRows([PENDING], [REVIEW, DECLINED], [], [OFFER]), "overview");
    expect(ISSUE_LIST_GROUPS).not.toContain("declined");
    expect(groups.map((group) => group.key)).not.toContain("declined");
    expect(issueGroupKey(DECLINED)).toBe("intake");
    expect(groups[0]).toMatchObject({ key: "intake", count: 3 });
    expect(ids(groups[0]!.rows)).toEqual([DECLINED.id, OFFER.shareUuid, PENDING.id]);
    expect(ids(groups.find((group) => group.key === "review")!.rows)).toEqual([REVIEW.id]);
  });

  it("组上的数、总览页签、统一的「待接受」条目、侧栏角标是同一个数", () => {
    const rows = buildRows([PENDING], [DECLINED], [], [OFFER]);
    const intakePending = notifyPendingCount(intakeListing([PENDING]));
    const items = pendingItemsOf({
      offers: [OFFER],
      intake: [PENDING],
      issues: [DECLINED],
      now: PENDING_NOW,
    });
    expect(intakeGroupOf(rows).count).toBe(3);
    expect(viewCounts(rows, intakePending).overview).toBe(3);
    expect(pendingDecisionCount(items)).toBe(3);
    // 宿主收件箱计数已含被拒绝退回的那一条（金样 issue_declined_back_cases.json）。
    expect(todoCount(intakePending, 1, 0, 1)).toBe(3);
  });

  it("已自动接收的单照旧：列在组里、不计件数、只给「查看任务」", () => {
    const without = buildRows([PENDING], [DECLINED], [], [OFFER]);
    const withAuto = buildRows([PENDING], [DECLINED], [], [OFFER], [AUTO]);
    const intakePending = notifyPendingCount(intakeListing([PENDING, AUTO]));
    expect(intakeGroupOf(withAuto).rows).toHaveLength(4);
    expect(intakeGroupOf(withAuto).count).toBe(intakeGroupOf(without).count);
    expect(viewCounts(withAuto, intakePending)).toEqual(viewCounts(without, intakePending));
    const auto = intakeGroupOf(withAuto).rows.find((row) => row.id === AUTO.id)!;
    expect(rowActionsOf(auto)).toEqual(["openTask"]);
    expect(isDeclinedBackRow(auto)).toBe(false);
  });

  it("处理之后（改派、交给 Agent、自己开始做）离开「待接受」", () => {
    const handledOnes: IssueRecord[] = [
      { ...DECLINED, selfStartedAt: 5 },
      { ...DECLINED, assigneeKind: "agent", assigneeThreadId: "t-1", status: "queued" },
      { ...DECLINED, status: "running" },
    ];
    for (const handled of handledOnes) {
      const row = issueRow(handled);
      expect(row.groupKey).not.toBe("intake");
      expect(isDeclinedBackRow(row)).toBe(false);
      expect(rowActionsOf(row)).not.toContain("handle");
    }
  });

  it("消息中心待办仍按「被拒绝」这一类分", () => {
    expect(quickGroups([], [DECLINED]).map((group) => group.id)).toEqual(["declined"]);
  });
});

describe("被拒绝退回的行：只给「处理」", () => {
  const row = issueRow(DECLINED);

  it("「处理」是主按钮，点了打开任务详情；不给完成、接受、拒绝", () => {
    // 本人负责、没结束，本来会给「完成」；这一行只留「处理」。
    expect(canComplete(DECLINED)).toBe(true);
    expect(isDeclinedBackRow(row)).toBe(true);
    expect(rowActionsOf(row)).toEqual(["handle"]);
    expect(primaryRowAction(rowActionsOf(row))).toBe("handle");
    expect(opensDetail("handle")).toBe(true);
    expect(rowActionLabelKey(row, "handle")).toBe("issues.list.action.handle");
  });

  it("行上不出负责人、截止插槽：改派和改截止在详情里做", () => {
    expect(rowEditable(row)).toBe(false);
  });

  // 原断言：对方写了原因就写原因原文（{ text: REASON }）。用户 11-19 定按稿加「拒绝原因：」前缀，
  // 改成带插值的文案键；没填原因的两条断言不变。
  it("提示：对方写了原因就写「拒绝原因：」加原文，没写按状态说明", () => {
    expect(rowHintOf(issueRow(withReason(DECLINED, REASON)))).toEqual({
      key: DECLINED_BACK_KEY.reason,
      values: { reason: REASON },
    });
    expect(rowHintOf(issueRow(withReason(DECLINED, " ")))).toEqual({
      key: `${SENT_HINT_PREFIX}declined`,
    });
    expect(rowHintOf(row)).toEqual({ key: `${SENT_HINT_PREFIX}declined` });
  });

  it("别的行不变：待接入、派来的任务给接受 / 拒绝，本人的普通任务可编辑并给「完成」", () => {
    const [offer, intake] = buildRows([PENDING], [], [], [OFFER]);
    expect(rowActionsOf(offer!)).toEqual(["accept", "reject"]);
    expect(rowActionsOf(intake!)).toEqual(["accept", "reject"]);
    const mine = issueRow(SELF_TODO);
    expect(rowActionsOf(mine)).toEqual(["complete"]);
    expect(rowEditable(mine)).toBe(true);
  });
});

describe("看板：被拒绝退回的卡片在「待接受」列", () => {
  const rows = buildRows([PENDING], [REVIEW, DECLINED]);
  const doneGroup = groupRows(rows, "done")[0]!;
  const columns = boardColumns(groupRows(rows, "overview"), "overview", doneGroup);
  const byKey = Object.fromEntries(columns.map((column) => [column.key, column]));
  const card = issueRow(DECLINED);

  it("计入「待接受」列头件数，「要我处理」列没有它，也没有「被拒绝」小节", () => {
    expect(columnOfRow(card)).toBe("intake");
    // 原断言：[PENDING, DECLINED]。用户 11-19 定按等待时间排，被拒绝得更早的这条排到前面
    //（看板和列表同一个顺序）。
    expect(ids(columnRows(byKey.intake!))).toEqual([DECLINED.id, PENDING.id]);
    expect(byKey.intake!.count).toBe(2);
    expect(ids(columnRows(byKey.needs!))).toEqual([REVIEW.id]);
    expect(NEEDS_SECTIONS).not.toContain("declined");
  });

  it("不能拖走，提示点开处理（不写接受 / 拒绝）；待接入的卡片提示不变；详情里 ↑↓ 仍能切到它", () => {
    expect(isDraggable(card)).toBe(false);
    expect(moveVerdict(card, "todo")).toEqual({ ok: false, labelKey: "drop.needsLocked" });
    expect(moveVerdict(card, "intake")).toBeNull();
    // 原写法取列里第一张（`[0]`）。按等待时间排之后第一张是被拒绝退回的任务，
    // 这里改成按种类取待接入的那张。
    const incoming = columnRows(byKey.intake!).find((row) => row.kind === "intake")!;
    expect(moveVerdict(incoming, "todo")).toEqual({ ok: false, labelKey: "drop.intakeLocked" });
    expect(boardOrder(columns)).toContain(DECLINED.id);
  });
});
