/**
 * 派出方（我派给同事）看到的状态（用户 11-16 定）：待接受 / 已接受 / 已交回 / 被拒绝四态的状态名、
 * 说明句、负责人 chip 小字和归组。宿主的派生状态分别是空闲 / 进行中 / 待验收 / 空闲（负责人已改回我）。
 */
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import { groupIssues } from "../issueLogic";
import { DECLINED_BACK_KEY } from "../list/declinedBackConstants";
import { issueGroupKey } from "../list/groupRows";
import { rowHintOf, rowStatusView } from "../list/rowColumns";
import { quickGroupOf, quickGroups } from "../quick/quickPanelLogic";
import {
  isDeclinedBack,
  SENT_DECLINED_BY_KEY,
  SENT_HINT_PREFIX,
  sentChipNote,
  taskStatusView,
} from "./assignerStatus";
import { issueStatusView } from "./inProgress";
import { assignedOutIssue, receivedIssue } from "./receivedTestFixtures";
import { STATUS_LABEL_KEY } from "./statusLabels";
import { issueStatusHintKey } from "./statusHint";

const STATUS = "issues.colleague.status.";

/** 被拒绝后宿主把负责人改回我自己、回到空闲。 */
function declinedBack(overrides: Partial<IssueRecord> = {}): IssueRecord {
  const base = assignedOutIssue("declined");
  return {
    ...base,
    assigneeKind: "self",
    colleague: base.colleague && { ...base.colleague, reason: "这周排不开" },
    ...overrides,
  };
}

const PENDING = assignedOutIssue("pending");
const ACCEPTED: IssueRecord = { ...assignedOutIssue("accepted"), status: "running" };
const SUBMITTED: IssueRecord = { ...assignedOutIssue("submitted"), status: "awaiting_review" };

describe("派出方四态：状态名与说明", () => {
  it("待接受：状态写「待接受」（等待图标），说明写在等对方接受，chip 小字「待接受」", () => {
    expect(taskStatusView(PENDING)).toEqual({ glyph: "queued", labelKey: `${STATUS}pending` });
    expect(issueStatusHintKey(PENDING)).toBe(`${SENT_HINT_PREFIX}pending`);
    expect(sentChipNote(PENDING)).toEqual({ key: `${STATUS}pending` });
    // 列表行与看板卡走同一处。
    const row = { kind: "issue", issue: PENDING } as const;
    expect(rowStatusView(row as never).labelKey).toBe(`${STATUS}pending`);
    expect(rowHintOf(row as never)).toEqual({ key: `${SENT_HINT_PREFIX}pending` });
    // 看板列不动：仍在「未开始」，不算要我处理。
    expect(issueGroupKey(PENDING)).toBe("todo");
  });

  it("已接受：状态写「已接受」，说明写还没交回；chip 不写小字", () => {
    expect(taskStatusView(ACCEPTED)).toEqual({ glyph: "running", labelKey: `${STATUS}accepted` });
    expect(issueStatusHintKey(ACCEPTED)).toBe(`${SENT_HINT_PREFIX}accepted`);
    expect(sentChipNote(ACCEPTED)).toBeNull();
    expect(issueGroupKey(ACCEPTED)).toBe("doing");
  });

  it("已交回：状态名沿用 v13e 的「待验收」，说明写同事已交回，归「待验收」", () => {
    expect(taskStatusView(SUBMITTED).labelKey).toBe(STATUS_LABEL_KEY.toReview);
    expect(issueStatusHintKey(SUBMITTED)).toBe(`${SENT_HINT_PREFIX}submitted`);
    expect(sentChipNote(SUBMITTED)).toBeNull();
    expect(quickGroupOf(SUBMITTED)).toBe("review");
  });

  // 原断言：状态写「已拒绝」（labelKey 为 `${STATUS}declined`）。用户 11-19 定：列表状态列、
  // 看板卡和详情标题旁都写「待处理」，图标不变；「已拒绝」只留在负责人 chip 的小字里
  //（下面两条 sentChipNote 的断言没改）。
  it("被拒绝：状态写「待处理」，说明写回到我手上，chip 小字带对方名字写「已拒绝」", () => {
    const issue = declinedBack();
    expect(isDeclinedBack(issue)).toBe(true);
    expect(taskStatusView(issue)).toEqual({ glyph: "stuck", labelKey: DECLINED_BACK_KEY.status });
    expect(issueStatusHintKey(issue)).toBe(`${SENT_HINT_PREFIX}declined`);
    expect(sentChipNote(issue)).toEqual({ key: SENT_DECLINED_BY_KEY, name: "Alice" });
    const anonymous = declinedBack();
    const info = anonymous.colleague;
    if (info) anonymous.colleague = { ...info, assigneeDisplay: " " };
    expect(sentChipNote(anonymous)).toEqual({ key: `${STATUS}declined` });
  });
});

describe("被拒绝进「要我处理」", () => {
  // 原断言：列表也归「被拒绝」组（issueGroupKey 为 "declined"）。用户 11-19 定被拒绝退回的并进「待接受」，
  // 列表、看板改归 "intake"；消息中心待办仍按「被拒绝」这一类。列表与看板的细节见 list/declinedBackRows.test.ts。
  it("消息中心待办归「被拒绝」这一类，列表和看板并进「待接受」，都算要我处理", () => {
    const issue = declinedBack();
    expect(quickGroupOf(issue)).toBe("declined");
    expect(issueGroupKey(issue)).toBe("intake");
    expect(groupIssues([issue]).needsMe).toEqual([issue]);
    const groups = quickGroups([], [issue]);
    expect(groups.map((group) => group.id)).toEqual(["declined"]);
    expect(groups[0]?.rows).toEqual([{ kind: "issue", issue }]);
    // 角标件数由宿主收件箱计数给（已含被拒绝），口径见 assignerStatus.declinedGolden.test.ts。
    expect(isDeclinedBack(issue)).toBe(true);
  });

  it("改派、交给 Agent、自己开始做、结束、停止、自己收回的都不算", () => {
    const cancelled = assignedOutIssue("cancelled");
    for (const issue of [
      declinedBack({ assigneeKind: "agent", assigneeThreadId: "t-1", status: "queued" }),
      declinedBack({ selfStartedAt: 5 }),
      declinedBack({ status: "running" }),
      declinedBack({ phase: "ended", status: "ended" }),
      declinedBack({ stopped: true }),
      { ...cancelled, assigneeKind: "self" } as IssueRecord,
    ]) {
      expect(isDeclinedBack(issue)).toBe(false);
      expect(quickGroupOf(issue)).not.toBe("declined");
    }
  });

  it("同事派给我的（接收方）不受影响", () => {
    const received = receivedIssue("pending");
    expect(isDeclinedBack(receivedIssue("declined"))).toBe(false);
    expect(taskStatusView(received)).toEqual(issueStatusView(received));
    expect(sentChipNote(received)).toBeNull();
  });
});
