/**
 * 「语言与外观」页上被用户主题接管的设置行下方的提示：主题带了区域背景 / 字体时，
 * 告诉用户这一项现在由主题决定，并给一个去「主题」页的链接。
 *
 * 设置行的提示位渲染在 `<p>` 里，这里只能出内联元素；没有被接管时返回 null，
 * 调用方用 `hint={a ?? b}` 串起来就不会多出一个空提示行。
 */
import { useTranslation } from "react-i18next";
import { emitUiEvent } from "../../../../platform/emit";
import { EVENT } from "../../../../platform/events";
import { logger } from "../../../../platform/log";
import { useUserThemeStore, type ThemeOverrides } from "../../../theme/store/userThemeStore";
import { pickLocalizedText } from "../../../theme/themeText";
import { SETTINGS_LINK_BUTTON_CLASS } from "../../ui/settingsStyles";

export type ThemeOverrideField = keyof ThemeOverrides;

const THEME_PAGE_TAB = "general.theme";

function openThemePage(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: THEME_PAGE_TAB }).catch((error: unknown) =>
    logger.warn("open theme settings failed", error),
  );
}

/** 被接管时返回提示节点，否则 null。 */
export function useThemeOverrideHint(field: ThemeOverrideField) {
  const { t, i18n } = useTranslation("settings");
  const overridden = useUserThemeStore((s) => s.runtime.overrides[field]);
  const manifestName = useUserThemeStore((s) => s.payload?.manifest.name);
  if (!overridden) return null;
  const name = pickLocalizedText(manifestName, i18n.language, t("theme.unnamed"));
  return (
    <span>
      {t(`theme.override.${field}`, { name })}{" "}
      <button type="button" className={SETTINGS_LINK_BUTTON_CLASS} onClick={openThemePage}>
        {t("theme.override.open")}
      </button>
    </span>
  );
}
