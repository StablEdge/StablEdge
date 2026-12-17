/**
 * `mcp_approval_released`：等待中的 MCP 确认卡因同服务器另一张卡的放行生效而自动放行。
 *
 * sidecar 已不带审批重新问过宿主、拿到了结果，这里只把那张卡标为已允许（与用户点「允许」后同一个
 * 终态），并撤掉它的常驻桌面通知。找不到卡（旧会话、已收尾）时什么也不做。
 */
import type { ChatSegment } from "../../../../entities/chat/types";
import type { StreamContext } from "../../../../stores/streamHandlers/streamSegments";
import type { ChatState } from "../../../../stores/chatState";
import {
  approvalNotificationTag,
  retractPendingCardNotification,
} from "../../../desktop-notification/pendingCardNotifications";

const PERMISSION_SEGMENT = "tool_permission";
const STATUS_PENDING = "pending";
const STATUS_APPROVED = "approved";

function isPendingCard(segment: ChatSegment, approvalId: string): boolean {
  return (
    segment.segType === PERMISSION_SEGMENT &&
    segment.metadata?.approvalId === approvalId &&
    (segment.metadata.status ?? STATUS_PENDING) === STATUS_PENDING
  );
}

/** 把这张还在等待的确认卡标为已允许；返回新段列表，没有命中时返回 null。 */
export function releaseApprovalCard(
  segments: readonly ChatSegment[],
  approvalId: string,
): ChatSegment[] | null {
  if (!approvalId || !segments.some((segment) => isPendingCard(segment, approvalId))) return null;
  return segments.map((segment) =>
    isPendingCard(segment, approvalId)
      ? { ...segment, metadata: { ...segment.metadata, status: STATUS_APPROVED } }
      : segment,
  );
}

export function handleMcpApprovalReleased(evt: Record<string, unknown>, ctx: StreamContext) {
  const approvalId = typeof evt.approval_id === "string" ? evt.approval_id : "";
  const tid = ctx.threadId;
  if (!releaseApprovalCard(ctx.get().segmentsByThread[tid] ?? [], approvalId)) return;
  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] ?? [];
    const next = releaseApprovalCard(current, approvalId) ?? current;
    return { segmentsByThread: { ...s.segmentsByThread, [tid]: next } };
  });
  retractPendingCardNotification(approvalNotificationTag(approvalId), tid);
}
