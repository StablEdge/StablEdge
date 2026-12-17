/**
 * 窗口投影时前端经 `mobile_push` 推给手机的帧类型。宿主 `src-tauri/src/mobile/commands/frames.rs`
 * 的 `PUSHABLE_TYPES` 只放行白名单里的类型，不在其中的直接回 `MOBILE_PUSH_TYPE_INVALID`。
 * 推帧入口的 `kind` 只收这里的类型，bridgePushKinds.test.ts 静态核对这份表 ⊆ `PUSHABLE_TYPES`
 * （12-09 `conversation.turn` 漏在白名单外，分页对话收不到最后一轮）。
 */
export const WINDOW_PUSH_KINDS = [
  "snapshot",
  "conversation.delta",
  "conversation.removed",
  "conversation.messages",
  "conversation.turn",
  "conversation.append",
  "projects.changed",
  "need.opened",
  "need.updated",
  "need.closed",
] as const;

export type WindowPushKind = (typeof WINDOW_PUSH_KINDS)[number];
