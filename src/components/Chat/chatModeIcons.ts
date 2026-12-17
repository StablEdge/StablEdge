import {
  CornerDownLeft,
  Focus,
  Layers,
  ListChecks,
  MessageCircle,
  Workflow,
  type LucideIcon,
} from "../../shared/ui/icons";
import type { UiChatMode } from "../../stores/chatStore";
import { UI_MODE_COMPLEX, UI_MODE_FOCUS, UI_MODE_TASK } from "../../entities/chat/modeTiers";

/** 各会话模式的图标；模式选择器与对话标签页共用。 */
export const CHAT_MODE_ICONS: Record<UiChatMode, LucideIcon> = {
  agent: Layers,
  [UI_MODE_COMPLEX]: ListChecks,
  chat: MessageCircle,
  plan: CornerDownLeft,
  [UI_MODE_TASK]: Workflow,
  [UI_MODE_FOCUS]: Focus,
};
