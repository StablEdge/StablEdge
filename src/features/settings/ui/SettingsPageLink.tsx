import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert, type InlineAlertTone } from "../../../shared/ui/InlineAlert";
import type { SettingsPageId } from "../navigation";
import { openSettingsPage, useSettingsPagePath } from "./settingsPageNav";
import { SETTINGS_LINK_BUTTON_CLASS } from "./settingsStyles";

/** 链接档文字按钮：点了跳到 `page`。 */
export function SettingsPageLink({
  page,
  children,
}: {
  page: SettingsPageId;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => openSettingsPage(page)}
      className={`${SETTINGS_LINK_BUTTON_CLASS} align-baseline`}
    >
      {children}
    </button>
  );
}

/** 文案里放链接的占位：译文写 `{{path}}`，渲染时在这里断开，换成链接。 */
const PATH_SLOT = "\u0000";

/**
 * 一行说明加跳转链接（挪走的设置项在原页留的指路、相关页之间的互链）。
 * `i18nKey` 在 settings 命名空间，译文里用 `{{path}}` 标出链接的位置，链接文字是目标页的
 * 「分组 › 页（› 小节）」。
 */
export function SettingsPageNote({
  i18nKey,
  page,
  section,
  tone = "neutral",
  testId,
}: {
  i18nKey: string;
  page: SettingsPageId;
  section?: string;
  tone?: InlineAlertTone;
  testId?: string;
}) {
  const { t } = useTranslation("settings");
  const path = useSettingsPagePath(page, section);
  const [before, after = ""] = t(i18nKey, { path: PATH_SLOT }).split(PATH_SLOT);
  return (
    <InlineAlert tone={tone} data-testid={testId}>
      {before}
      <SettingsPageLink page={page}>{path}</SettingsPageLink>
      {after}
    </InlineAlert>
  );
}
