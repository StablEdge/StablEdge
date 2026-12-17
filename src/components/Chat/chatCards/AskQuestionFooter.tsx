import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import { Send } from "../../../shared/ui/icons";
import {
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/**
 * 提问卡底栏的几种状态：
 * - `pending`：正常等待回答；
 * - `forwardable`：提问已失效，但回答仍可作为一条新消息发出；
 * - `forwarded`：失效后回答已作为新消息发出；
 * - `expired`：失效且无法转发（无对话上下文）；
 * - `answered`：已正常作答，不显示底栏。
 */
export type AskQuestionFooterState =
  | "pending"
  | "forwardable"
  | "forwarded"
  | "expired"
  | "answered";

/**
 * 提问卡底栏的左侧提示和右侧「提交 / 作为新消息发送」按钮。底栏本身和「不自动过期」开关
 * 由 DecisionCard 外壳摆放，这里只给内容。
 */
export function askQuestionFooter({
  state,
  pendingHint,
  canSubmit,
  onSubmit,
  t,
}: {
  state: AskQuestionFooterState;
  /** `pending` 时左侧的进度 / 快捷键提示。 */
  pendingHint: string;
  canSubmit: boolean;
  onSubmit: () => void;
  t: TFunction<"chat">;
}): { footerHint?: string; trailingActions?: ReactNode } {
  if (state === "answered") return {};
  if (state === "expired") return { footerHint: t("question.expiredHint") };
  if (state === "forwarded") return { footerHint: t("question.forwardedHint") };
  const forwardable = state === "forwardable";
  return {
    footerHint: forwardable ? t("question.expiredForwardHint") : pendingHint,
    trailingActions: (
      <button
        type="button"
        onClick={onSubmit}
        disabled={!canSubmit}
        className={CHAT_BUTTON_PRIMARY_CLASS}
      >
        <Send size={CHAT_BUTTON_ICON_SIZE} />
        {forwardable ? t("question.sendAsMessage") : t("question.submit")}
      </button>
    ),
  };
}
