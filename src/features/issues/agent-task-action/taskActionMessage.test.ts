import { describe, expect, it } from "vitest";
import type { TaskActionSpec } from "../../../entities/chat/taskActionConfirmKind";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { TASK_REASON_MAX_CHARS } from "../colleague/taskActionConstants";
import {
  appendMessageReceipt,
  clipMessage,
  initialMessage,
  messageReady,
  messageRuleOf,
  REVIEW_REASON_MAX_CHARS,
  sentMessageOf,
  withMessage,
} from "./taskActionMessage";

const spec = (patch: Partial<TaskActionSpec>): TaskActionSpec => ({
  action: "approve",
  itemKey: "",
  issueId: "i-1",
  reason: "",
  comment: "",
  toThread: "this",
  threadId: "",
  source: "",
  reviewVia: "colleague",
  execPreview: null,
  wouldAccept: false,
  title: "",
  from: "",
  dueAt: null,
  ...patch,
});

describe("messageRuleOf", () => {
  it("同事那一路通过：留言可清空，上限是转发回复上限", () => {
    expect(messageRuleOf(spec({}))).toEqual({
      field: "comment",
      max: TEAM_SHARE.replyMaxChars,
      required: false,
      toColleague: true,
    });
  });

  it("同事那一路退回：理由必填，上限是派任务原因上限", () => {
    expect(messageRuleOf(spec({ action: "return" }))).toEqual({
      field: "reason",
      max: TASK_REASON_MAX_CHARS,
      required: true,
      toColleague: true,
    });
  });

  it("本机验收：上限是验收意见上限，不发给同事", () => {
    const rule = messageRuleOf(spec({ reviewVia: "thread" }));
    expect(rule?.max).toBe(REVIEW_REASON_MAX_CHARS);
    expect(rule?.toColleague).toBe(false);
  });

  it("接受 / 拒绝没有可改的留言", () => {
    expect(messageRuleOf(spec({ action: "accept" }))).toBeNull();
    expect(messageRuleOf(spec({ action: "decline" }))).toBeNull();
  });
});

describe("clipMessage / initialMessage", () => {
  it("没超限原样返回", () => {
    expect(clipMessage("好", 3)).toEqual({ text: "好", clipped: false });
  });

  it("超限按码点截断，不劈开表情", () => {
    expect(clipMessage("ab😀c", 3)).toEqual({ text: "ab😀", clipped: true });
  });

  it("初始留言取 Agent 给的对应字段并截断", () => {
    const task = spec({ action: "return", reason: "x".repeat(TASK_REASON_MAX_CHARS + 1) });
    const rule = messageRuleOf(task);
    expect(rule).not.toBeNull();
    const initial = initialMessage(task, rule!);
    expect(initial.clipped).toBe(true);
    expect(initial.text).toHaveLength(TASK_REASON_MAX_CHARS);
  });
});

describe("withMessage / messageReady", () => {
  it("用卡上的原文替换对应字段", () => {
    const task = spec({ comment: "原文" });
    expect(withMessage(task, messageRuleOf(task)!, "改过").comment).toBe("改过");
  });

  it("必填时空白不能确认；可选时可以", () => {
    const back = messageRuleOf(spec({ action: "return" }));
    expect(messageReady(back, "  ")).toBe(false);
    expect(messageReady(back, "缺图")).toBe(true);
    expect(messageReady(messageRuleOf(spec({})), "")).toBe(true);
    expect(messageReady(null, "")).toBe(true);
  });
});

describe("回执里的留言", () => {
  it("没留言时回执不变", () => {
    expect(appendMessageReceipt("approve", { text: "", failedCode: "" })).toBe("approve");
    expect(sentMessageOf("approve")).toEqual({ text: "", failedCode: "" });
  });

  it("多行留言原样往返", () => {
    const receipt = appendMessageReceipt("approve", { text: "第一行\n第二行", failedCode: "" });
    expect(sentMessageOf(receipt)).toEqual({ text: "第一行\n第二行", failedCode: "" });
  });

  it("留言没发出：带错误码，留言里像标记的文字不误判", () => {
    const sent = { text: "备注\nmessage_failed: 假的", failedCode: "SHARE_REVOKED" };
    const receipt = appendMessageReceipt("approve", sent);
    expect(sentMessageOf(receipt)).toEqual(sent);
  });
});
