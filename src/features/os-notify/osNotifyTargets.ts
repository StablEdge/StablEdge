/**
 * 新增提醒点击后去哪（系统通知方案第 14 节）。
 *
 * 和待办的目标一样用宿主通用的会话目标 `{kind:"conversation", id}`，id 带本模块的前缀，宿主当不透明
 * 字符串原样回传：
 * - `channel-peer:<provider>:<peer_id>`：渠道名单外的新会话等你批准（N5），打开远端控制页；
 * - `notice:<通知 id>`：铃铛里等你处理的企业通知（N7），打开消息面板并定位到这一条。
 */
import type { DesktopNotifyTarget } from "../../platform/notification";
import { CONVERSATION_NOTIFY_TARGET_KIND } from "./osNotifyConstants";
import { OS_NOTIFY_TARGET_PREFIX } from "./osNotifyConstants";

const PEER_SEPARATOR = ":";

export function channelPeerTarget(provider: string, peerId: string): DesktopNotifyTarget {
  return {
    kind: CONVERSATION_NOTIFY_TARGET_KIND,
    id: `${OS_NOTIFY_TARGET_PREFIX.CHANNEL_PEER}${provider}${PEER_SEPARATOR}${peerId}`,
  };
}

export function noticeTargetId(noticeId: string): string {
  return `${OS_NOTIFY_TARGET_PREFIX.NOTICE}${noticeId}`;
}

export function noticeTarget(noticeId: string): DesktopNotifyTarget {
  return { kind: CONVERSATION_NOTIFY_TARGET_KIND, id: noticeTargetId(noticeId) };
}

/** 会话目标的 id 是不是本模块的（同事转发的监听据此跳过，不当成认不出的 id）。 */
export function isOsNotifyTargetId(id: string): boolean {
  return Object.values(OS_NOTIFY_TARGET_PREFIX).some((prefix) => id.startsWith(prefix));
}

function refAfter(target: unknown, prefix: string): string | null {
  if (!target || typeof target !== "object") return null;
  const t = target as Record<string, unknown>;
  if (t.kind !== CONVERSATION_NOTIFY_TARGET_KIND || typeof t.id !== "string") return null;
  return t.id.startsWith(prefix) ? t.id.slice(prefix.length) || null : null;
}

/** 渠道待批准目标里的渠道（`provider`）；不是这类目标返回 null。 */
export function channelPeerProviderOf(target: unknown): string | null {
  const ref = refAfter(target, OS_NOTIFY_TARGET_PREFIX.CHANNEL_PEER);
  if (!ref) return null;
  const [provider] = ref.split(PEER_SEPARATOR);
  return provider || null;
}

/** 企业通知目标里的通知 id；不是这类目标返回 null。 */
export function noticeIdOf(target: unknown): string | null {
  return refAfter(target, OS_NOTIFY_TARGET_PREFIX.NOTICE);
}
