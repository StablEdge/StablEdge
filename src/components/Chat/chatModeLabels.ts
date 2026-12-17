/**
 * 输入框档位名的 i18n 键（chat 命名空间）：档位选择器与「/」菜单的模式提示共用一份。
 */
import type { UiChatMode } from "../../entities/chat";
import { UI_MODE_COMPLEX, UI_MODE_FOCUS, UI_MODE_TASK } from "../../entities/chat/modeTiers";

export const CHAT_MODE_LABEL_KEY: Readonly<Record<UiChatMode, string>> = {
  agent: "mode.agentLite.label",
  [UI_MODE_COMPLEX]: "mode.agentComplex.label",
  chat: "mode.chat.label",
  plan: "mode.plan.label",
  [UI_MODE_TASK]: "mode.task.label",
  [UI_MODE_FOCUS]: "mode.focus.label",
};
