/**
 * 跨对话来信轮（peer message）在问题导航里的识别。
 *
 * 来信轮由 `peerInboxDeliverer` 以普通 `sendMessage` 发出：段的 `role` / `segType` 仍是 `user`，
 * 正文是信件原文（「UB 会话：…」这类开头只是对方写的字，不能拿来判断）。唯一可靠的标识在用户段
 * metadata 上：`peerMessages`（信件视图列表）与 `systemOrigin === "peer_message"`。
 * Host 的用户消息索引（`thread_user_messages_list`）已按同样的规则带上 `origin`；这里只用于
 * 前端已加载段的回退（见 `questionSource.ts`）。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { SYSTEM_ORIGIN_PEER_MESSAGE } from "../../peer-inbox/constants";
import { toPeerMessages } from "../../peer-inbox/peerMessages";

const USER_SEG_TYPE = "user";

export function isPeerUserSegment(segment: ChatSegment): boolean {
  if (segment.segType !== USER_SEG_TYPE) return false;
  const metadata = segment.metadata;
  if (!metadata) return false;
  return (
    metadata.systemOrigin === SYSTEM_ORIGIN_PEER_MESSAGE ||
    toPeerMessages(metadata.peerMessages).length > 0
  );
}

/** 各段列表里来信轮的 turnId。 */
export function collectPeerTurnIds(...lists: Array<ChatSegment[] | undefined>): Set<string> {
  const ids = new Set<string>();
  for (const list of lists) {
    for (const segment of list ?? []) {
      if (isPeerUserSegment(segment)) ids.add(segment.turnId);
    }
  }
  return ids;
}
