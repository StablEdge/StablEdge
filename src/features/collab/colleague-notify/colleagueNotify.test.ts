/** 同事与待办系统通知的统一规则、发送参数和待办任务目标。 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../desktop-notification/actionRequiredOptions", () => ({
  actionRequiredOptions: (tag: string) => ({ kind: "action_required", tag }),
}));

import { DESKTOP_NOTIFY_KIND } from "../../../platform/notification";
import { CONVERSATION_NOTIFY_TARGET_KIND } from "../../os-notify/osNotifyConstants";
import {
  isIssueNotifyId,
  issueIdFromActivationTarget,
  issueNotifyTarget,
  pendingIdFromActivationTarget,
  pendingNotifyTarget,
} from "./issueNotifyTarget";
import {
  COLLEAGUE_NOTIFY_EVENT,
  COLLEAGUE_NOTIFY_RULES,
  COLLEAGUE_TOAST_BACKGROUND_ONLY,
  colleagueNotifyRule,
} from "./notifyRules";
import { colleagueToastOptions } from "./toastOptions";

const E = COLLEAGUE_NOTIFY_EVENT;
const MESSAGE = { toast: true, actionRequired: false, strip: true, topic: "message" };
const TODO = { toast: true, actionRequired: false, strip: true, topic: "todo" };
const ASK = { toast: true, actionRequired: true, strip: true, topic: "action" };

describe("统一规则表", () => {
  it("每类事件都有规则，取值与用户 11-19、12-01 定的一致", () => {
    expect(COLLEAGUE_NOTIFY_RULES).toEqual({
      [E.SHARE_RECEIVED]: MESSAGE,
      [E.TASK_RECEIVED]: TODO,
      [E.SHARE_REPLIED]: MESSAGE,
      [E.AGENT_REQUEST]: ASK,
      [E.SENT_TASK_ACCEPTED]: TODO,
      [E.SENT_TASK_SUBMITTED]: TODO,
      [E.SENT_TASK_DECLINED]: TODO,
      [E.INTAKE_NEW]: TODO,
      [E.INTAKE_AUTO_ACCEPTED]: { toast: true, actionRequired: false, strip: false, topic: "todo" },
      [E.TODO_OVERDUE]: TODO,
      [E.QUESTION_PENDING]: ASK,
      [E.CHANNEL_PEER_PENDING]: ASK,
      [E.CHANNEL_INBOUND]: MESSAGE,
      [E.NOTICE_ACTION]: ASK,
    });
    expect(Object.keys(COLLEAGUE_NOTIFY_RULES).sort()).toEqual(Object.values(E).sort());
  });

  it("只在应用在后台时弹；等用户处理的是 Agent 请求、待答、渠道待批准和企业待处理", () => {
    expect(COLLEAGUE_TOAST_BACKGROUND_ONLY).toBe(true);
    const asking = Object.values(E).filter((event) => colleagueNotifyRule(event).actionRequired);
    expect(asking).toEqual([
      E.AGENT_REQUEST,
      E.QUESTION_PENDING,
      E.CHANNEL_PEER_PENDING,
      E.NOTICE_ACTION,
    ]);
  });
});

describe("发送参数", () => {
  it("信息类：kind=info，带去重键和只在后台弹；有 tag 才带 tag", () => {
    expect(colleagueToastOptions(E.SHARE_REPLIED, { dedupeKey: "k", tag: "t" })).toEqual({
      kind: DESKTOP_NOTIFY_KIND.INFO,
      tag: "t",
      dedupeKey: "k",
      backgroundOnly: true,
      topic: "message",
    });
    expect(colleagueToastOptions(E.INTAKE_NEW, { dedupeKey: "k" })).toEqual({
      kind: DESKTOP_NOTIFY_KIND.INFO,
      dedupeKey: "k",
      backgroundOnly: true,
      topic: "todo",
    });
  });

  it("等处理类：用常驻的那组参数；没有 tag 无法撤回，按信息类发", () => {
    expect(colleagueToastOptions(E.AGENT_REQUEST, { dedupeKey: "k", tag: "t" })).toEqual({
      kind: DESKTOP_NOTIFY_KIND.ACTION_REQUIRED,
      tag: "t",
      dedupeKey: "k",
      backgroundOnly: true,
      topic: "action",
    });
    expect(colleagueToastOptions(E.AGENT_REQUEST, { dedupeKey: "k" }).kind).toBe(
      DESKTOP_NOTIFY_KIND.INFO,
    );
  });
});

describe("待办任务目标", () => {
  const target = issueNotifyTarget("iss-1");

  it("用通用会话目标，id 带 issue: 前缀，能原样解析回来", () => {
    expect(target).toEqual({ kind: CONVERSATION_NOTIFY_TARGET_KIND, id: "issue:iss-1" });
    expect(isIssueNotifyId("issue:iss-1")).toBe(true);
    expect(isIssueNotifyId("colleague:x")).toBe(false);
    expect(issueIdFromActivationTarget(target)).toBe("iss-1");
  });

  it("其它目标、空 id、不是对象的都不认", () => {
    expect(issueIdFromActivationTarget(null)).toBeNull();
    expect(issueIdFromActivationTarget({ kind: "thread", thread_id: "issue:iss-1" })).toBeNull();
    expect(
      issueIdFromActivationTarget({ kind: CONVERSATION_NOTIFY_TARGET_KIND, id: "colleague:x" }),
    ).toBeNull();
    expect(
      issueIdFromActivationTarget({ kind: CONVERSATION_NOTIFY_TARGET_KIND, id: "issue:" }),
    ).toBeNull();
  });

  // 同事转发的点击监听跳过待办目标的用例见 colleague-share/entry/shareDesktopNotify.issueTargets.test.ts。
});

describe("「待接受」新单的目标", () => {
  const PENDING_ID = "issues-pending:in-1";
  const target = pendingNotifyTarget("in-1");

  it("用通用会话目标，id 带 issues-pending: 前缀，和任务目标互不认错", () => {
    expect(target).toEqual({ kind: CONVERSATION_NOTIFY_TARGET_KIND, id: PENDING_ID });
    expect(isIssueNotifyId(PENDING_ID)).toBe(true);
    expect(pendingIdFromActivationTarget(target)).toBe("in-1");
    expect(issueIdFromActivationTarget(target)).toBeNull();
    expect(pendingIdFromActivationTarget(issueNotifyTarget("iss-1"))).toBeNull();
  });

  it("其它目标、空 id、不是对象的都不认", () => {
    expect(pendingIdFromActivationTarget(null)).toBeNull();
    expect(pendingIdFromActivationTarget({ kind: "thread", thread_id: PENDING_ID })).toBeNull();
    expect(
      pendingIdFromActivationTarget({ kind: CONVERSATION_NOTIFY_TARGET_KIND, id: "colleague:x" }),
    ).toBeNull();
    expect(
      pendingIdFromActivationTarget({
        kind: CONVERSATION_NOTIFY_TARGET_KIND,
        id: "issues-pending:",
      }),
    ).toBeNull();
  });
});
