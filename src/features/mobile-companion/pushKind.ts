/**
 * 推送 kind（relay-service.md §2.2）：取值由宿主 `PushKind` enum 经 codegen 给出类型，这里只做具名常量。
 */
import type { PushKind } from "../../generated/commands";

export const PUSH_KIND = {
  APPROVAL: "approval",
  QUESTION: "question",
  DONE: "done",
  FAILED: "failed",
  TEST: "test",
  /** 收件类（系统通知方案 D9）：只由宿主推，前端 bridgeNotify 不推这三类。 */
  TODO_NEW: "todo_new",
  CHANNEL_PEER: "channel_peer",
  CHANNEL_INBOUND: "channel_inbound",
} as const satisfies Record<string, PushKind>;
