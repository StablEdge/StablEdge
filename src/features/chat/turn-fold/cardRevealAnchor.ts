/**
 * 提问卡、确认卡外层的定位锚点：挂 `data-conversation-reveal-segment=<段 id>`，「N 件待确认」
 * 提醒条的「查看」/ 上一条 / 下一条和待确定的镜像定位按段 id 找得到这张卡（12-09 起；此前卡片
 * 外层没有任何段 id 属性，定位请求一直等不到 DOM，点了没反应）。
 */
import type { RenderPart } from "../../../components/Chat/MessageRenderBlocks";
import { REVEAL_ANCHOR_ATTR } from "../../conversation-find/constants";

export type ToolPermissionPart = Extract<RenderPart, { type: "tool_permission" }>;

export function cardAnchorProps(
  part: RenderPart,
): Partial<Record<typeof REVEAL_ANCHOR_ATTR, string>> {
  if (part.type !== "ask_question" && part.type !== "tool_permission") return {};
  return part.anchorSegmentId ? { [REVEAL_ANCHOR_ATTR]: part.anchorSegmentId } : {};
}
