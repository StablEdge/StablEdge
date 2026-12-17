/**
 * 等待中的确认卡在别处落定或变了样，按 approval_id 找本对话里那张还在等的卡：
 *
 * - `mcp_approval_released`：同服务器另一张 MCP 卡的放行生效，这张自动放行（见 mcpApprovalReleased）；
 * - `tool_permission_group`：长期记忆合卡（Q-286）的人数 / 领头变化，更新卡上的人数提示；
 *   接任领头的卡补一条桌面通知（跟随成员当初没弹）；
 * - `tool_permission_settled`：同组另一张卡已作答或超时，这张按结果收起、落库并撤通知。
 *
 * 已有结局的卡不动；对话没载入内存（找不到卡）时什么也不做，免得半截分段落盘覆盖历史。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { SETTLED_OUTCOME_STATUS } from "../../entities/chat/approvalExpiry";
import { handleMcpApprovalReleased } from "../../features/abilities/mcp/chat/mcpApprovalReleased";
import {
  approvalNotificationTag,
  retractPendingCardNotification,
} from "../../features/desktop-notification/pendingCardNotifications";
import { SSE_AGENT_EVENT } from "../../platform/events";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { notifyPendingApproval } from "./streamNotifications";
import { permissionGroupMetadata } from "./toolSegmentMetadata";

type SettleHandler = (evt: Record<string, unknown>, ctx: StreamContext) => void;

const PERMISSION_SEGMENT = "tool_permission";
const STATUS_PENDING = "pending";
const STATUS_EXPIRED = "expired";

const isCard = (segment: ChatSegment, approvalId: string) =>
  segment.segType === PERMISSION_SEGMENT && segment.metadata?.approvalId === approvalId;

const isPendingCard = (segment: ChatSegment, approvalId: string) =>
  isCard(segment, approvalId) && (segment.metadata?.status ?? STATUS_PENDING) === STATUS_PENDING;

/** 给这张还在等的卡合并 metadata；返回新段列表，没有命中时返回 null。 */
export function patchPendingCard(
  segments: readonly ChatSegment[],
  approvalId: string,
  patch: Record<string, unknown>,
): ChatSegment[] | null {
  if (!approvalId || !segments.some((segment) => isPendingCard(segment, approvalId))) return null;
  return segments.map((segment) =>
    isPendingCard(segment, approvalId)
      ? { ...segment, metadata: { ...segment.metadata, ...patch } }
      : segment,
  );
}

/** 改本对话里的卡并落库；返回改后的那张卡，没改时返回 null。 */
function applyPatch(
  ctx: StreamContext,
  approvalId: string,
  patch: Record<string, unknown>,
): ChatSegment | null {
  const tid = ctx.threadId;
  if (!patchPendingCard(ctx.get().segmentsByThread[tid] ?? [], approvalId, patch)) return null;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] ?? [];
    const next = patchPendingCard(current, approvalId, patch) ?? current;
    return { segmentsByThread: { ...s.segmentsByThread, [tid]: next } };
  });
  const segments = ctx.get().segmentsByThread[tid] ?? [];
  ctx.scheduleSave(tid, segments);
  return segments.find((segment) => isCard(segment, approvalId)) ?? null;
}

const approvalIdOf = (evt: Record<string, unknown>) =>
  typeof evt.approval_id === "string" ? evt.approval_id : "";

export function handlePermissionGroup(evt: Record<string, unknown>, ctx: StreamContext): void {
  const approvalId = approvalIdOf(evt);
  const patch = permissionGroupMetadata(evt);
  if (!approvalId || !patch.groupId) return;
  const card = applyPatch(ctx, approvalId, patch);
  if (card && patch.groupLeader === true) {
    const toolName = typeof card.metadata?.toolName === "string" ? card.metadata.toolName : "";
    notifyPendingApproval(ctx.threadId, approvalId, toolName);
  }
}

export function handlePermissionSettled(evt: Record<string, unknown>, ctx: StreamContext): void {
  const approvalId = approvalIdOf(evt);
  const outcome = typeof evt.outcome === "string" ? evt.outcome : "";
  const status = SETTLED_OUTCOME_STATUS[outcome] ?? STATUS_EXPIRED;
  if (!approvalId || !applyPatch(ctx, approvalId, { status })) return;
  retractPendingCardNotification(approvalNotificationTag(approvalId), ctx.threadId);
}

/** 主流（`STREAM_EVENT_HANDLERS`）与后台子代理事件共用的分发表。 */
export const APPROVAL_SETTLE_HANDLERS: Readonly<Record<string, SettleHandler>> = {
  [SSE_AGENT_EVENT.MCP_APPROVAL_RELEASED]: handleMcpApprovalReleased,
  [SSE_AGENT_EVENT.TOOL_PERMISSION_GROUP]: handlePermissionGroup,
  [SSE_AGENT_EVENT.TOOL_PERMISSION_SETTLED]: handlePermissionSettled,
};

/** 这类事件的处理函数；不是这类事件时返回 undefined。 */
export function approvalSettleHandler(type: string): SettleHandler | undefined {
  if (!Object.hasOwn(APPROVAL_SETTLE_HANDLERS, type)) return undefined;
  return APPROVAL_SETTLE_HANDLERS[type];
}
