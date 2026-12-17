/**
 * Q-314 内容合规检测（关键词命中提醒）的宿主命令：命中详情、处置，员工告知的读取与确认。
 * 宿主实现由规划写（对齐稿 §7.3、§8：桥方法和 Tauri 命令共用一份实现）。
 *
 * 命令名表照 `foldersCommands.ts` 的做法放在本文件的 `CONTENT_AUDIT_CMD`（`commands.ts` 的行数基线只降不升），
 * check:structure 会把它和 `CMD` 合起来校验，每条命令恰好一次。
 *
 * 过渡封装（同 `approvalCommands.ts`）：`src/generated/commands.ts` 要等桌面跑 codegen:commands 才有这几条命令的
 * 类型，在那之前结果按 `unknown` 收下，形状由调用方的纯函数解析（`features/messages/content-audit/contentAuditView.ts`、
 * `features/messages/content-audit/notice/noticeView.ts`）。codegen 之后可以改成强类型调用。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */
import type { NotificationsSnapshot } from "../generated/commands";
import { requireAccountScopeToken } from "./accountScope";
import { invokeCommand } from "./invoke";

/** 宿主命令名（表体里不能有花括号，见 scripts/cmd-tables.mjs）。 */
export const CONTENT_AUDIT_CMD = {
  /** 命中详情：UB `op=context` 原样（员工、事件、命中词和打码片段）。 */
  NOTIFICATIONS_CONTEXT: "notifications_context",
  /** 处置「已处理 / 忽略」：返回整份通知快照（形状同 notifications_list）。 */
  NOTIFICATIONS_ACT: "notifications_act",
  /** 员工告知：ContentAuditNotice 或 null（个人身份、企业没开检测）。 */
  NOTICE_GET: "content_audit_notice_get",
  /** 员工点「知道了」：宿主记下并广播告知变化事件，返回同 NOTICE_GET。 */
  NOTICE_ACK: "content_audit_notice_ack",
} as const;

export interface NotificationActInput {
  notificationId: string;
  /** `resolve` / `ignore`（取值见 features/messages/content-audit/contentAuditConstants.ts）。 */
  action: string;
  /** 备注；没填为 null。 */
  note: string | null;
  /** 前端生成；重试原样复用（同 approval_decide）。 */
  idempotencyKey: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 只核对快照的骨架（计数和 items 数组），条目字段照 notifications_list 的生成类型用。 */
export function isNotificationsSnapshot(value: unknown): value is NotificationsSnapshot {
  return (
    isRecord(value) &&
    typeof value.available === "boolean" &&
    typeof value.revision === "number" &&
    typeof value.unread_count === "number" &&
    typeof value.pending_action_count === "number" &&
    Array.isArray(value.items)
  );
}

/** 命中详情（形状见对齐稿 §7.1 `op=context`）；宿主只透传，不缓存、不替换打码标记。 */
export function getNotificationContext(notificationId: string): Promise<unknown> {
  return invokeCommand<unknown>(CONTENT_AUDIT_CMD.NOTIFICATIONS_CONTEXT, {
    id: notificationId,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 处置；返回的快照形状不对时给 null，调用方改为重读一次快照。 */
export async function actOnNotification(
  input: NotificationActInput,
): Promise<NotificationsSnapshot | null> {
  const raw = await invokeCommand<unknown>(CONTENT_AUDIT_CMD.NOTIFICATIONS_ACT, {
    id: input.notificationId,
    action: input.action,
    note: input.note,
    idempotencyKey: input.idempotencyKey,
    scopeToken: requireAccountScopeToken(),
  });
  return isNotificationsSnapshot(raw) ? raw : null;
}

/** 员工告知的当前值。 */
export function getContentAuditNotice(): Promise<unknown> {
  return invokeCommand<unknown>(CONTENT_AUDIT_CMD.NOTICE_GET);
}

/** 员工确认已看过告知。 */
export function ackContentAuditNotice(): Promise<unknown> {
  return invokeCommand<unknown>(CONTENT_AUDIT_CMD.NOTICE_ACK, {
    scopeToken: requireAccountScopeToken(),
  });
}
