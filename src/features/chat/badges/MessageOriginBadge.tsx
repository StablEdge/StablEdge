/**
 * 消息来源徽标：标在用户气泡 / 问题导航上，说明这条不是一轮普通提问。
 * 目前只有「插话」（主对话运行中补充、未打断生成）；新增来源在 `ORIGIN_LABEL_KEY` 里登记。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_ORIGIN_LABEL_GAP_CLASS } from "../render-window/chatSpacing";

export const MESSAGE_ORIGIN = {
  USER_STEER: "userSteer",
} as const;

export type MessageOrigin = (typeof MESSAGE_ORIGIN)[keyof typeof MESSAGE_ORIGIN];

const ORIGIN_LABEL_KEY: Record<MessageOrigin, string> = {
  [MESSAGE_ORIGIN.USER_STEER]: "message.origin.userSteer",
};

const ORIGIN_HINT_KEY: Record<MessageOrigin, string> = {
  [MESSAGE_ORIGIN.USER_STEER]: "message.origin.userSteerHint",
};

const BADGE_CLASS =
  "inline-flex shrink-0 items-center rounded-full border border-line px-1.5 text-micro leading-4 text-fg-subtle";

export function MessageOriginBadge({
  origin,
  className = "",
}: {
  origin: MessageOrigin;
  className?: string;
}) {
  const { t } = useTranslation("chat");
  return (
    <span
      className={`${BADGE_CLASS} ${className}`}
      title={t(ORIGIN_HINT_KEY[origin])}
      data-testid="message-origin-badge"
      data-origin={origin}
    >
      {t(ORIGIN_LABEL_KEY[origin])}
    </span>
  );
}

/** 用户气泡外框：徽标右对齐挂在气泡上方，与子代理插话的标记同一位置。 */
export function MessageOriginFrame({
  origin,
  children,
}: {
  origin: MessageOrigin;
  children: ReactNode;
}) {
  return (
    // 标签靠右，气泡本身拉满宽度：外层用 items-end 会让气泡缩到内容宽，展开后被挤成一列。
    <div
      data-testid="message-origin-frame"
      className={`flex flex-col ${CHAT_ORIGIN_LABEL_GAP_CLASS}`}
    >
      <MessageOriginBadge origin={origin} className="self-end" />
      {children}
    </div>
  );
}
