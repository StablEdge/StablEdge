import { ArrowUpCircle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import {
  TITLEBAR_BUTTON_ICON_SIZE,
  TITLEBAR_TEXT_BUTTON_CLASS,
} from "../../shared/ui/titlebarButtonStyles";
import { useUpdateStore } from "./updateStore";

export const UPDATE_READY_TITLEBAR_BUTTON_TEST_ID = "update-ready-titlebar-button";

/**
 * 标题栏「更新已就绪」：安装包在后台下好之后才出现，平时不占位置。
 * 点它不直接重启，而是打开更新窗口——那里有更新内容和「重启并更新」按钮，
 * 有任务在跑时还会提醒，避免在标题栏上误点一下就打断正在进行的对话。
 */
export function UpdateReadyTitlebarButton() {
  const { t } = useTranslation("shell");
  const readyVersion = useUpdateStore((state) => state.readyVersion);
  const openModal = useUpdateStore((state) => state.openModal);

  if (!readyVersion) return null;

  const hint = t("updates.ready.titlebarHint", { version: readyVersion });
  return (
    <button
      type="button"
      data-window-control="true"
      data-testid={UPDATE_READY_TITLEBAR_BUTTON_TEST_ID}
      className={TITLEBAR_TEXT_BUTTON_CLASS}
      title={hint}
      aria-label={hint}
      onClick={openModal}
    >
      <ArrowUpCircle size={TITLEBAR_BUTTON_ICON_SIZE} className="shrink-0 text-brand" />
      <span>{t("updates.ready.titlebar")}</span>
    </button>
  );
}
