/**
 * 来源链接怎么打开：https 用系统浏览器，消息中心会话（如同事转发 `colleague:<uuid>`）定位到
 * 消息面板里那一行，其余（飞书 `feishu:` 内部链接等）不可点。判定沿用任务关联的规则：
 * `isWebLink` 与 `parseConversationId`，不另拼协议。
 * 外部平台（0.4.7 P1 规格表 `link`）只按链接本身判定：规格表写 `web` 的平台由宿主存 https 链接，
 * 这里不按平台名另开分支；`internal` 的平台链接不可点，留给后续阶段按平台适配器打开。
 */
import { logger } from "../../../platform/log";
import { openExternal } from "../../../platform/shell";
import { parseConversationId } from "../../messages/panel-focus/conversationId";
import { openMessagePanelAt } from "../../messages/panel-focus/messagePanelFocusStore";
import { isWebLink } from "../intake/intakeLogic";

export type SourceLinkTarget = "web" | "message" | null;

export function sourceLinkTarget(link: string | null | undefined): SourceLinkTarget {
  if (!link) return null;
  if (isWebLink(link)) return "web";
  if (parseConversationId(link)) return "message";
  return null;
}

/** 打开来源原处；打不开只记日志（标签旁没有地方放错误）。 */
export function openSourceLink(link: string): void {
  const target = sourceLinkTarget(link);
  if (target === "web") {
    void openExternal(link).catch((error: unknown) =>
      logger.warn("[issues] 打开来源链接失败", error),
    );
  } else if (target === "message") {
    openMessagePanelAt({ conversationId: link });
  }
}
