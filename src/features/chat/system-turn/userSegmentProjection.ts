/**
 * 用户段 → RenderTurn 的投影（renderTurns 只调用这一处）：正文与锚点之外，带上系统轮判定
 * 所需的来源（`metadata.systemOrigin`）、是否轮中送达（`metadata.midRoundDelivery`）和是否带附件。
 *
 * 附件只认落库 metadata 里实际存在的键：图片是 `imageAttachments`（发送时写入）与旧数据的
 * `image_attachments`（见 stores/historyLegacy）。非图片文件不进 metadata，而是以 `<file:…>`
 * 标签写在正文里，正文因此非空，本就不会被判成系统轮。
 */
import { midRoundDeliveryOf } from "../../../entities/chat/midRoundDelivery";
import { META_PLUGIN_ORIGIN } from "../../../entities/chat/pluginOrigin";
import type { ChatSegment, RenderTurn } from "../../../entities/chat/types";

export const IMAGE_ATTACHMENTS_META_KEY = "imageAttachments";
export const LEGACY_IMAGE_ATTACHMENTS_META_KEY = "image_attachments";
const ATTACHMENT_META_KEYS = [IMAGE_ATTACHMENTS_META_KEY, LEGACY_IMAGE_ATTACHMENTS_META_KEY];
const SYSTEM_ORIGIN_META_KEY = "systemOrigin";

export function segmentHasAttachments(segment: Pick<ChatSegment, "metadata">): boolean {
  return ATTACHMENT_META_KEYS.some((key) => {
    const value: unknown = segment.metadata?.[key];
    return Array.isArray(value) && value.length > 0;
  });
}

/** 把一条 `user` 段并进所属的用户轮（同一轮可能有多条用户段，正文按序拼接）。 */
export function mergeUserSegment(turn: RenderTurn, segment: ChatSegment): void {
  turn.userText = `${turn.userText ?? ""}${segment.content}`;
  turn.userSegmentId = turn.userSegmentId ?? segment.id;
  const origin: unknown = segment.metadata?.[SYSTEM_ORIGIN_META_KEY];
  if (typeof origin === "string" && origin) turn.systemOrigin = origin;
  if (midRoundDeliveryOf(segment)) turn.midRound = true;
  if (segment.metadata?.[META_PLUGIN_ORIGIN]) turn.pluginInitiated = true;
  if (segmentHasAttachments(segment)) turn.hasAttachments = true;
}
