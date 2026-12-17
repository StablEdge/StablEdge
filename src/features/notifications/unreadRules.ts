/**
 * 通知「未读」统一判定（Q278-5）：蓝点、打开即已读的乐观计数、各筛选未读数都只调这里。
 *
 * 与 UB unread 口径一致：未读 = read_at 为空 **且** 没有被撤回（`resolution.result === "revoked"`）。
 * 撤回的通知仍可能出现在列表里（审批等非 share 类；share 类撤回宿主已移除），但不显示蓝点、不计入角标，
 * 也不再发 read。宿主侧同一口径见 `src-tauri/src/sync/notifications_unread.rs`。
 */
import { NOTIFICATION_RESULT_REVOKED } from "./constants";

interface UnreadLike {
  read_at?: string | null;
}

/** resolution 由宿主序列化时带上；generated/commands.ts 待重新生成；生成前按形状宽松读取。 */
const RESOLUTION_FIELD = "resolution";
const RESULT_FIELD = "result";

export function isRevokedNotification(entry: unknown): boolean {
  if (entry === null || typeof entry !== "object") return false;
  const resolution = (entry as Record<string, unknown>)[RESOLUTION_FIELD];
  if (resolution === null || typeof resolution !== "object" || Array.isArray(resolution)) {
    return false;
  }
  return (resolution as Record<string, unknown>)[RESULT_FIELD] === NOTIFICATION_RESULT_REVOKED;
}

export function isNotificationUnread(entry: UnreadLike): boolean {
  const unreadFlag = entry.read_at === null || entry.read_at === undefined;
  return unreadFlag && !isRevokedNotification(entry);
}
