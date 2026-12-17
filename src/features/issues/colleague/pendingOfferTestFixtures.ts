/** 测试夹具：收件箱里的派任务列表项（box=inbox）与待接受任务。 */
import type { ShareListItem } from "../../../generated/commands";
import type { PendingOffer } from "./pendingOffers";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

export const ASSIGNER_UUID = "0123456789abcdef0123456789abcdef";

/** 同事派给我的任务；`status` 默认还在等我接受。 */
export function inboxTaskShare(
  uuid: string,
  status: string = COLLEAGUE_TASK_STATUS.pending,
  overrides: Partial<ShareListItem> = {},
): ShareListItem {
  return {
    share_uuid: uuid,
    kind: "message",
    via: "assign",
    reply_mode: "group",
    title: `task-${uuid}`,
    note: null,
    sender: { user_uuid: ASSIGNER_UUID, display_name: "陈思远", avatar_url: null, active: true },
    created_at: "2026-11-13T08:00:00Z",
    revoked: false,
    task: {
      request_id: `req-${uuid}`,
      status,
      status_at: null,
      status_by_user_uuid: null,
      reason: null,
      reason_code: null,
      suggest_user_uuid: null,
      submitted_summary: null,
      progress: null,
      last_nudged_at: null,
      timeline: [],
    },
    ...overrides,
  };
}

export function pendingOffer(overrides: Partial<PendingOffer> = {}): PendingOffer {
  return {
    shareUuid: "share-1",
    title: "整理发版清单",
    assignerUuid: ASSIGNER_UUID,
    assignerName: "陈思远",
    createdAt: 1_000,
    ...overrides,
  };
}
