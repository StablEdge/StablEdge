/**
 * 任务详情操作区的摆放：各状态列哪些操作、先后顺序、哪个是主操作、哪些要先填内容。
 * 能不能做由 `issueLogic` 和派任务状态决定（各有自己的测试），这里只看摆放。
 */
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import { assignedOutIssue, receivedIssue } from "../colleague/receivedTestFixtures";
import { ASSIGNEE_KEY, TASK_SUMMARY_MAX_CHARS } from "../colleague/taskActionConstants";
import { issueRecord } from "../issueTestFixtures";
import {
  DETAIL_ACTION,
  detailActionSpecs,
  showsAssignerRow,
  type DetailAction,
} from "./detailActionLogic";
import { DETAIL_KEY } from "./detailConstants";

const { PRIMARY, DANGER, GHOST, SOFT } = ACTION_BUTTON_VARIANT;
const STARTED = 1_700_000_000_000;
const SELF_IDLE = issueRecord({ assigneeKind: "self", assigneeThreadId: null, status: "idle" });

function actionsOf(issue: IssueRecord, readOnly = false): DetailAction[] {
  return detailActionSpecs(issue, readOnly).map((spec) => spec.action);
}

function specOf(issue: IssueRecord, action: DetailAction) {
  const spec = detailActionSpecs(issue, false).find((item) => item.action === action);
  if (!spec) throw new Error(`没有 ${action}`);
  return spec;
}

/** 主按钮（一行里最多一个）。 */
function primaryOf(issue: IssueRecord): DetailAction[] {
  return detailActionSpecs(issue, false)
    .filter((spec) => spec.variant === PRIMARY)
    .map((spec) => spec.action);
}

describe("detailActionSpecs：交给 Agent 的任务", () => {
  it("执行中：停止、结束任务靠左，回复靠右，没有主按钮", () => {
    const running = issueRecord();
    expect(actionsOf(running)).toEqual([
      DETAIL_ACTION.stop,
      DETAIL_ACTION.close,
      DETAIL_ACTION.reply,
    ]);
    expect(specOf(running, DETAIL_ACTION.stop)).toMatchObject({ lead: true, variant: DANGER });
    expect(specOf(running, DETAIL_ACTION.close)).toMatchObject({ lead: true, variant: GHOST });
    expect(specOf(running, DETAIL_ACTION.reply)).toMatchObject({ lead: false, variant: SOFT });
    expect(primaryOf(running)).toEqual([]);
  });

  it("执行者在等回答：回复是主操作", () => {
    expect(primaryOf(issueRecord({ status: "awaiting_answer" }))).toEqual([DETAIL_ACTION.reply]);
  });

  it("待验收：打回在前、验收通过排最后并且是主操作", () => {
    const review = issueRecord({ status: "awaiting_review" });
    expect(actionsOf(review).slice(-2)).toEqual([DETAIL_ACTION.reject, DETAIL_ACTION.accept]);
    expect(primaryOf(review)).toEqual([DETAIL_ACTION.accept]);
  });

  it("越档待批：不批准 / 批准，批准是主操作，不出验收", () => {
    const escalating = issueRecord({ status: "awaiting_review", escalationTier: "commit" });
    expect(actionsOf(escalating).slice(-2)).toEqual([DETAIL_ACTION.deny, DETAIL_ACTION.approve]);
    expect(actionsOf(escalating)).not.toContain(DETAIL_ACTION.accept);
    expect(primaryOf(escalating)).toEqual([DETAIL_ACTION.approve]);
  });

  it("投递失败：重试投递是主操作", () => {
    const failed = issueRecord({ status: "delivery_failed" });
    expect(actionsOf(failed)).toContain(DETAIL_ACTION.retry);
    expect(primaryOf(failed)).toEqual([DETAIL_ACTION.retry]);
  });

  it("已结束：只有恢复", () => {
    const ended = issueRecord({ status: "ended", phase: "ended" });
    expect(actionsOf(ended)).toEqual([DETAIL_ACTION.resume]);
    expect(primaryOf(ended)).toEqual([DETAIL_ACTION.resume]);
  });

  it("执行区只读：一个都不列", () => {
    expect(actionsOf(issueRecord(), true)).toEqual([]);
    expect(actionsOf(SELF_IDLE, true)).toEqual([]);
  });
});

describe("detailActionSpecs：我自己负责的任务", () => {
  it("没开始：结束任务 + 开始做（主操作）；开始后换成停下，没有主按钮", () => {
    expect(actionsOf(SELF_IDLE)).toEqual([DETAIL_ACTION.close, DETAIL_ACTION.selfStart]);
    expect(primaryOf(SELF_IDLE)).toEqual([DETAIL_ACTION.selfStart]);
    const started = { ...SELF_IDLE, selfStartedAt: 9 };
    expect(actionsOf(started)).toEqual([DETAIL_ACTION.close, DETAIL_ACTION.selfStop]);
    expect(primaryOf(started)).toEqual([]);
  });
});

describe("detailActionSpecs：同事派来的任务", () => {
  it("已接受、还没点开始：只有交回，主按钮让给「开始做」", () => {
    const accepted = receivedIssue("accepted");
    expect(actionsOf(accepted)).toEqual([DETAIL_ACTION.submit]);
    expect(primaryOf(accepted)).toEqual([]);
  });

  it("已开始或被打回后开始：交回是主操作", () => {
    for (const status of ["accepted", "returned"]) {
      expect(primaryOf(receivedIssue(status, STARTED))).toEqual([DETAIL_ACTION.submit]);
    }
  });

  it("已交回：没有可做的；对方取消后：只剩结束任务", () => {
    expect(actionsOf(receivedIssue("submitted"))).toEqual([]);
    expect(actionsOf(receivedIssue("cancelled"))).toEqual([DETAIL_ACTION.close]);
  });

  it("执行区只读时交回照旧能点", () => {
    expect(actionsOf(receivedIssue("accepted"), true)).toEqual([DETAIL_ACTION.submit]);
  });
});

describe("要先填内容的操作", () => {
  it("打回、回复、交回必填；停止、结束任务、恢复选填", () => {
    const review = issueRecord({ status: "awaiting_review" });
    expect(specOf(review, DETAIL_ACTION.reject).form).toEqual({
      labelKey: DETAIL_KEY.returnReason,
      required: true,
    });
    expect(specOf(review, DETAIL_ACTION.reply).form?.required).toBe(true);
    expect(specOf(review, DETAIL_ACTION.stop).form?.required).toBe(false);
    const ended = issueRecord({ status: "ended", phase: "ended" });
    expect(specOf(ended, DETAIL_ACTION.resume).form?.required).toBe(false);
  });

  it("结束任务带结束方式；交回预填交付说明并限制字数", () => {
    expect(specOf(SELF_IDLE, DETAIL_ACTION.close).form).toMatchObject({
      required: false,
      outcome: true,
    });
    expect(specOf(receivedIssue("accepted"), DETAIL_ACTION.submit).form).toEqual({
      labelKey: ASSIGNEE_KEY.panelSubmitted,
      required: true,
      maxChars: TASK_SUMMARY_MAX_CHARS,
      prefill: true,
    });
  });

  it("验收通过、批准、不批准、重试、开始做、停下点了直接做", () => {
    const review = issueRecord({ status: "awaiting_review" });
    expect(specOf(review, DETAIL_ACTION.accept).form).toBeNull();
    const escalating = issueRecord({ status: "awaiting_review", escalationTier: "commit" });
    expect(specOf(escalating, DETAIL_ACTION.approve).form).toBeNull();
    expect(specOf(escalating, DETAIL_ACTION.deny).form).toBeNull();
    const failed = issueRecord({ status: "delivery_failed" });
    expect(specOf(failed, DETAIL_ACTION.retry).form).toBeNull();
    expect(specOf(SELF_IDLE, DETAIL_ACTION.selfStart).form).toBeNull();
    expect(specOf({ ...SELF_IDLE, selfStartedAt: 9 }, DETAIL_ACTION.selfStop).form).toBeNull();
  });
});

describe("showsAssignerRow", () => {
  it("我派给同事、还在途时另起一行；对方已通过、别人派给我的、普通任务都不占行", () => {
    expect(showsAssignerRow(assignedOutIssue("accepted"))).toBe(true);
    expect(showsAssignerRow(assignedOutIssue("submitted"))).toBe(true);
    expect(showsAssignerRow(assignedOutIssue("approved"))).toBe(false);
    expect(showsAssignerRow(receivedIssue("accepted"))).toBe(false);
    expect(showsAssignerRow(issueRecord())).toBe(false);
  });
});
