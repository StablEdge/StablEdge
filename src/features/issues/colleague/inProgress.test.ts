import { describe, expect, it } from "vitest";
import { issueRecord } from "../issueTestFixtures";
import { issueGroupKey } from "../list/groupRows";
import {
  isColleagueAwaitingPeer,
  isColleagueInProgress,
  isColleagueUnderway,
  issueStatusView,
} from "./inProgress";
import { STATUS_LABEL_KEY } from "./statusLabels";
import { ASSIGNEE_KEY, COLLEAGUE_IN_PROGRESS } from "./taskActionConstants";

const STARTED = 1_700_000_000_000;
const IN_PROGRESS_KEY = `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_IN_PROGRESS}`;

/** 同事派任务映射到的本机任务：宿主派生状态一直是 idle。 */
function assigned(status: string, startedAt: number | null, role = "assignee") {
  return {
    ...issueRecord({ id: "iss-9", status: "idle", assigneeKind: "self" }),
    colleague: {
      shareUuid: "share-1",
      requestId: "req-1",
      role,
      assigneeUserUuid: "alice",
      assigneeDisplay: "Alice",
      status,
      statusAt: 1,
      reason: null,
      reasonCode: null,
      suggestUserUuid: null,
      submittedSummary: null,
      startedAt,
    },
  } as ReturnType<typeof issueRecord>;
}

describe("同事派给我的任务：归组与状态标签对得上", () => {
  it("刚接受、没开始：未开始", () => {
    const issue = assigned("accepted", null);
    expect(isColleagueUnderway(issue)).toBe(false);
    expect(issueGroupKey(issue)).toBe("todo");
    expect(issueStatusView(issue).labelKey).toBe("issues.status.idle");
  });

  it("点了「开始做」：进行中，标签是处理中", () => {
    for (const status of ["accepted", "returned"]) {
      const issue = assigned(status, STARTED);
      expect(isColleagueInProgress(issue)).toBe(true);
      expect(issueGroupKey(issue)).toBe("doing");
      expect(issueStatusView(issue).labelKey).toBe(IN_PROGRESS_KEY);
    }
  });

  it("已交回等对方验收：进行中，标签是「待对方验收」", () => {
    const issue = assigned("submitted", null);
    expect(isColleagueAwaitingPeer(issue)).toBe(true);
    expect(isColleagueInProgress(issue)).toBe(false);
    expect(issueGroupKey(issue)).toBe("doing");
    expect(issueStatusView(issue)).toEqual({
      glyph: "queued",
      labelKey: STATUS_LABEL_KEY.awaitingPeer,
    });
  });

  it("被打回、还没重新开始：回到未开始", () => {
    const issue = assigned("returned", null);
    expect(isColleagueUnderway(issue)).toBe(false);
    expect(issueGroupKey(issue)).toBe("todo");
  });

  it("本机任务已关掉：归已完成，不算等对方验收", () => {
    const closed = {
      ...assigned("submitted", null),
      status: "ended",
      phase: "ended",
    } as ReturnType<typeof issueRecord>;
    expect(isColleagueAwaitingPeer(closed)).toBe(false);
    expect(issueGroupKey(closed)).toBe("done");
  });

  it("我是派出方：不受影响（对方交回时宿主另有待你验收的状态）", () => {
    const mine = assigned("submitted", STARTED, "assigner");
    expect(isColleagueUnderway(mine)).toBe(false);
    expect(issueGroupKey(mine)).toBe("todo");
    expect(issueStatusView(mine).labelKey).toBe("issues.status.idle");
  });

  it("不是派任务：照旧", () => {
    const plain = issueRecord({ id: "p", status: "idle" });
    expect(isColleagueUnderway(plain)).toBe(false);
    expect(issueGroupKey(plain)).toBe("todo");
  });
});

describe("Agent 已交付的自建任务：标签是「待验收」", () => {
  it("普通任务 Agent 交付后：待验收，图标仍是宿主状态", () => {
    const issue = issueRecord({ id: "own", status: "awaiting_review" });
    expect(issueStatusView(issue)).toEqual({
      glyph: "awaiting_review",
      labelKey: STATUS_LABEL_KEY.toReview,
    });
  });

  it("我派给同事的任务在宿主「待验收」时也是待验收", () => {
    const issue: ReturnType<typeof issueRecord> = {
      ...assigned("submitted", null, "assigner"),
      status: "awaiting_review",
    };
    expect(issueStatusView(issue).labelKey).toBe(STATUS_LABEL_KEY.toReview);
  });

  it("越档待批：仍是宿主的「等我审」", () => {
    const issue = issueRecord({ id: "esc", status: "awaiting_review", escalationTier: "push_pr" });
    expect(issueStatusView(issue).labelKey).toBe("issues.status.awaiting_review");
  });
});
