import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_FILE,
  CHAT_PANE_ID_TERMINAL,
  type ChatPaneId,
} from "./constants";

export function useChatPaneLabels(): Record<ChatPaneId, string> {
  const { t } = useTranslation("workspace");

  return useMemo(
    () => ({
      [CHAT_PANE_ID_FILE]: t("pane.file"),
      [CHAT_PANE_ID_CONVERSATION]: t("pane.conversation"),
      [CHAT_PANE_ID_EDITOR]: t("pane.editor"),
      [CHAT_PANE_ID_TERMINAL]: t("pane.terminal"),
    }),
    [t],
  );
}
