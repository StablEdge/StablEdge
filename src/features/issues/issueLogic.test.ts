import { describe, expect, it } from "vitest";
import type { IssueStatus } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { ISSUE_ERROR } from "../../platform/issueErrorCodes";
import { ISSUE_GROUPS, NEEDS_ME_STATUSES, STATUS_TONE } from "./constants";
import { ESCALATION_DETAIL_TRUNCATED_MARK } from "./escalationConstants";
import {
  escalationTruncated,
  executionActions,
  groupIssues,
  issueActions,
  issueErrorDetail,
  issueErrorKey,
  issueGroup,
  needsMe,
  offeredTiers,
} from "./issueLogic";
import { issueRecord } from "./issueTestFixtures";

const ALL_STATUSES = Object.keys(STATUS_TONE) as IssueStatus[];

describe("issue grouping by who it waits on", () => {
  it("puts exactly the four needs-me statuses into the needsMe group", () => {
    const grouped = ALL_STATUSES.filter((status) => needsMe(status));
    expect(grouped).toEqual([...NEEDS_ME_STATUSES]);
    expect(grouped).toEqual(["delivery_failed", "awaiting_answer", "awaiting_review", "stuck"]);
  });

  it("maps every status to one of the three groups", () => {
    for (const status of ALL_STATUSES) {
      expect(ISSUE_GROUPS).toContain(issueGroup(issueRecord({ status })));
    }
    expect(issueGroup(issueRecord({ status: "ended" }))).toBe("ended");
    expect(issueGroup(issueRecord({ status: "awaiting_agent_review" }))).toBe("dispatched");
    expect(issueGroup(issueRecord({ status: "queued" }))).toBe("dispatched");
    expect(issueGroup(issueRecord({ status: "stuck" }))).toBe("needsMe");
  });

  it("sorts by priority then recency, ended by end time", () => {
    const groups = groupIssues([
      issueRecord({ id: "a", status: "stuck", priority: 1, updatedAt: 5 }),
      issueRecord({ id: "b", status: "awaiting_answer", priority: 3, updatedAt: 1 }),
      issueRecord({ id: "c", status: "awaiting_review", priority: 1, updatedAt: 9 }),
      issueRecord({ id: "d", status: "running" }),
      issueRecord({ id: "e", status: "ended", endedAt: 2, updatedAt: 2 }),
      issueRecord({ id: "f", status: "ended", endedAt: 7, updatedAt: 7 }),
    ]);
    expect(groups.needsMe.map((issue) => issue.id)).toEqual(["b", "c", "a"]);
    expect(groups.dispatched.map((issue) => issue.id)).toEqual(["d"]);
    expect(groups.ended.map((issue) => issue.id)).toEqual(["f", "e"]);
  });
});

describe("tier options", () => {
  it("never offers production even if the host lists it", () => {
    expect(offeredTiers(["read_only", "local_edit", "push_pr", "production"])).toEqual([
      "read_only",
      "local_edit",
      "push_pr",
    ]);
  });
});

describe("available actions", () => {
  it("offers review only when awaiting my review without a pending escalation", () => {
    expect(issueActions(issueRecord({ status: "awaiting_review" })).review).toBe(true);
    expect(issueActions(issueRecord({ status: "awaiting_review" })).reviewAccept).toBe(true);
    expect(issueActions(issueRecord({ status: "running" })).reviewAccept).toBe(false);
    const escalated = issueActions(
      issueRecord({ status: "awaiting_review", escalationTier: "merge" }),
    );
    expect(escalated.review).toBe(false);
    expect(escalated.reviewAccept).toBe(false);
    expect(escalated.escalation).toBe(true);
  });

  it("offers retry only for failed deliveries", () => {
    expect(issueActions(issueRecord({ status: "delivery_failed" })).retryDelivery).toBe(true);
    expect(issueActions(issueRecord({ status: "queued" })).retryDelivery).toBe(false);
  });

  it("allows resume on ended agent issues that were not stopped", () => {
    expect(issueActions(issueRecord({ status: "ended" })).resume).toBe(true);
    expect(issueActions(issueRecord({ status: "ended", stopped: true })).resume).toBe(false);
    const ended = issueActions(issueRecord({ status: "ended" }));
    expect(ended.close).toBe(false);
    expect(ended.stop).toBe(false);
  });

  it("allows resume on ended self-assigned issues too, never on open ones", () => {
    const self = { assigneeKind: "self", assigneeThreadId: null } as const;
    expect(issueActions(issueRecord({ ...self, status: "ended" })).resume).toBe(true);
    expect(issueActions(issueRecord({ ...self, status: "ended", stopped: true })).resume).toBe(
      false,
    );
    expect(issueActions(issueRecord({ ...self, status: "idle" })).resume).toBe(false);
  });

  it("has no reply / stop for self-assigned issues", () => {
    const actions = issueActions(
      issueRecord({ assigneeKind: "self", assigneeThreadId: null, status: "idle" }),
    );
    expect(actions.reply).toBe(false);
    expect(actions.stop).toBe(false);
    expect(actions.openThread).toBe(false);
    expect(actions.close).toBe(true);
  });
});

describe("escalation truncated", () => {
  it("only trusts the host truncation mark, not the length", () => {
    const long = "x".repeat(400);
    expect(escalationTruncated(issueRecord({ escalationDetail: long }))).toBe(false);
    expect(escalationTruncated(issueRecord({ escalationDetail: null }))).toBe(false);
    const marked = `git push${ESCALATION_DETAIL_TRUNCATED_MARK}`;
    expect(escalationTruncated(issueRecord({ escalationDetail: marked }))).toBe(true);
  });
});

describe("error text keys", () => {
  it("maps a denied mandate to its own message", () => {
    const error = new CommandError({
      code: ISSUE_ERROR.ISSUE_MANDATE_DENIED,
      message: "policy changed",
      retryable: false,
    });
    expect(issueErrorKey(error)).toBe("issues.error.ISSUE_MANDATE_DENIED");
    expect(issueErrorDetail(error)).toBe("policy changed");
  });

  it("falls back to the generic message for unknown errors", () => {
    expect(issueErrorKey(new Error("boom"))).toBe("issues.error.generic");
    expect(issueErrorKey(new CommandError({ code: "OTHER", message: "x", retryable: false }))).toBe(
      "issues.error.generic",
    );
    expect(issueErrorDetail("raw")).toBe("raw");
  });
});

describe("executionActions", () => {
  it("只读时去掉回复 / 结束 / 停止等执行区动作，只保留打开会话；不只读时原样", () => {
    const actions = issueActions(issueRecord({ status: "queued" }));
    expect(actions.reply && actions.close && actions.stop).toBe(true);
    expect(executionActions(actions, false)).toEqual(actions);
    const locked = executionActions(actions, true);
    expect(locked.reply || locked.close || locked.stop || locked.resume).toBe(false);
    expect(locked.review || locked.escalation || locked.retryDelivery).toBe(false);
    const review = issueActions(issueRecord({ status: "awaiting_review" }));
    expect(executionActions(review, true).reviewAccept).toBe(false);
    expect(locked.openThread).toBe(actions.openThread);
  });
});
