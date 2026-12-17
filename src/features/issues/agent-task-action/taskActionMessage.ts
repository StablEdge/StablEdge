/**
 * 「处理同事任务」确认卡上验收留言（approve 的 comment / return 的 reason）的纯函数（用户 11-19 定）：
 * 卡上完整显示要发出的原文，本人可以改或清空；超出上限按现有规则截断并提示；确认后和结果一起发。
 *
 * | 验收走哪一路 | 动作 | 字段 | 上限 | 能否清空 | 怎么发 |
 * |---|---|---|---|---|---|
 * | colleague | approve | comment | 转发回复上限 | 能，清空只发结果 | 「通过」成功后作为一条回复发到这条派任务 |
 * | colleague | return | reason | 派任务原因上限 | 不能（UB 要求退回带原因） | 随「退回」一起发 |
 * | thread | approve / return | comment / reason | 本人验收意见上限 | approve 能，return 不能 | 本人验收意见 |
 *
 * 回给 Agent 的回执按行追加实际发出的原文，结局行也从回执取，所以本人改过的内容 Agent 和卡上都看得到。
 */
import {
  TASK_ACTION,
  TASK_REVIEW_VIA,
  type TaskActionSpec,
} from "../../../entities/chat/taskActionConfirmKind";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { TASK_REASON_MAX_CHARS } from "../colleague/taskActionConstants";

/** 本人验收意见上限，与宿主 `issues/constants.rs::REASON_MAX_CHARS` 一致。 */
export const REVIEW_REASON_MAX_CHARS = 1_000;

export const MESSAGE_FIELD = { COMMENT: "comment", REASON: "reason" } as const;
export type MessageField = (typeof MESSAGE_FIELD)[keyof typeof MESSAGE_FIELD];

export interface MessageRule {
  field: MessageField;
  max: number;
  /** 清空后不能确认（退回必须带原因）。 */
  required: boolean;
  /** 会发给同事（否则是交给本机负责的 Agent 的验收意见）。 */
  toColleague: boolean;
}

/** 只有验收（approve / return）的留言可改；其余动作返回 null。 */
export function messageRuleOf(spec: TaskActionSpec): MessageRule | null {
  const approve = spec.action === TASK_ACTION.APPROVE;
  if (!approve && spec.action !== TASK_ACTION.RETURN) return null;
  const toColleague = spec.reviewVia === TASK_REVIEW_VIA.COLLEAGUE;
  const field = approve ? MESSAGE_FIELD.COMMENT : MESSAGE_FIELD.REASON;
  let max = REVIEW_REASON_MAX_CHARS;
  if (toColleague) max = approve ? TEAM_SHARE.replyMaxChars : TASK_REASON_MAX_CHARS;
  return { field, max, required: !approve, toColleague };
}

export interface ClippedMessage {
  text: string;
  /** 原文超出上限、已截断。 */
  clipped: boolean;
}

/** 按上限截断（按码点计，不劈开代理对）。 */
export function clipMessage(text: string, max: number): ClippedMessage {
  const points = Array.from(text);
  if (points.length <= max) return { text, clipped: false };
  return { text: points.slice(0, max).join(""), clipped: true };
}

/** 卡上的初始留言：Agent 给的原文，超限先截断。 */
export function initialMessage(spec: TaskActionSpec, rule: MessageRule): ClippedMessage {
  return clipMessage(spec[rule.field], rule.max);
}

/** 用本人确认时卡上的留言替换 Agent 给的原文。 */
export function withMessage(spec: TaskActionSpec, rule: MessageRule, text: string): TaskActionSpec {
  return { ...spec, [rule.field]: text };
}

/** 确认按钮能不能点：必填时不能为空。 */
export function messageReady(rule: MessageRule | null, text: string): boolean {
  return !rule?.required || text.trim() !== "";
}

const LINE_BREAK = "\n";
/** 回执里实际发出的原文（放最后一行起，到末尾为止）。 */
export const RECEIPT_MESSAGE_PREFIX = "message: ";
/** 结果已执行、留言没发出（approve 走同事那一路时）：后跟错误码。 */
export const RECEIPT_MESSAGE_FAILED_PREFIX = "message_failed: ";

export interface SentMessage {
  /** 实际发出（或要发出）的原文；空串表示没留言。 */
  text: string;
  /** 留言没发出时的错误码；发出了为空串。 */
  failedCode: string;
}

/** 在回执后追加留言行；没留言且没失败时原样返回。 */
export function appendMessageReceipt(receipt: string, sent: SentMessage): string {
  const lines = [receipt];
  if (sent.failedCode) lines.push(`${RECEIPT_MESSAGE_FAILED_PREFIX}${sent.failedCode}`);
  if (sent.text.trim()) lines.push(`${RECEIPT_MESSAGE_PREFIX}${sent.text}`);
  return lines.join(LINE_BREAK);
}

/** 从回执取实际发出的留言；回执里没有留言行时返回 `{text: "", failedCode: ""}`。 */
export function sentMessageOf(receipt: string): SentMessage {
  const marker = `${LINE_BREAK}${RECEIPT_MESSAGE_PREFIX}`;
  const at = receipt.indexOf(marker);
  const head = at < 0 ? receipt : receipt.slice(0, at);
  const text = at < 0 ? "" : receipt.slice(at + marker.length);
  const failedLine = head
    .split(LINE_BREAK)
    .find((line) => line.startsWith(RECEIPT_MESSAGE_FAILED_PREFIX));
  const failedCode = failedLine
    ? failedLine.slice(RECEIPT_MESSAGE_FAILED_PREFIX.length).trim()
    : "";
  return { text, failedCode };
}
