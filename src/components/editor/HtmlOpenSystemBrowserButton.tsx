import { useTranslation } from "react-i18next";
import { Globe } from "../../shared/ui/icons";
import { MenuEntryIcon } from "../../features/app-open/MenuEntryIcon";
import { browserBrandIconHtml } from "../../features/app-open/appBrandIcons";
import { useSystemBrowser } from "../../features/app-open/systemBrowser";
import { OpenExternalAppButton } from "../../shared/ui/OpenExternalAppButton";
import {
  OPEN_EXTERNAL_APP_ICON_PX,
  type OpenExternalAppButtonSize,
} from "../../shared/ui/openExternalAppButtonConstants";
import { openHtmlInSystemBrowser } from "./htmlOpen";

/**
 * HTML 文件「在系统浏览器打开」快捷按钮，与 Office 的「用系统应用打开」同一外观
 * （{@link OpenExternalAppButton}）。图标优先用宿主取到的默认浏览器真实图标（彩色，
 * 与 Office 的彩色应用图标并列一致），取不到退回内置品牌图形，再退回地球线框。
 */
export function HtmlOpenSystemBrowserButton({
  path,
  size = "xs",
}: {
  path: string;
  size?: OpenExternalAppButtonSize;
}) {
  const { t } = useTranslation("editor");
  const browser = useSystemBrowser();
  const label = t("browser.openHtmlExternal");
  const title = browser?.name ? `${label} - ${browser.name}` : label;

  return (
    <OpenExternalAppButton
      title={title}
      size={size}
      testId="file-open-system-browser"
      onClick={() => openHtmlInSystemBrowser(path)}
    >
      <MenuEntryIcon
        icon={Globe}
        iconSrc={browser?.icon}
        iconHtml={browser?.icon ? null : browserBrandIconHtml(browser?.id)}
        size={OPEN_EXTERNAL_APP_ICON_PX[size]}
        className="shrink-0 text-fg-secondary"
      />
    </OpenExternalAppButton>
  );
}
