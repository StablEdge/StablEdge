import { useTranslation } from "react-i18next";
import type { HtmlPreviewNetwork } from "../../../../generated/commands";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  HTML_PREVIEW_NETWORK_ORDER,
  PREF_KEY_HTML_PREVIEW_NETWORK,
  PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS,
  RUN_SCRIPTS_PREF,
} from "../../../editor/html-script-preview/constants";
import { parseHtmlPreviewNetwork } from "../../../editor/html-script-preview/useHtmlPreviewSession";
import { SettingsSection, SettingsSelectRow, SettingsToggleRow } from "../../ui/SettingsRows";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";

const NETWORK_NAME_KEY: Record<HtmlPreviewNetwork, string> = {
  offline: "file.htmlRunNetworkOffline",
  resources: "file.htmlRunNetworkResources",
  full: "file.htmlRunNetworkFull",
};

/**
 * HTML 预览的两项默认值（界面稿第 7 帧）：运行脚本、联网方式。与编辑器预览条读写同一组偏好键，
 * 预览条上的「运行脚本」开关会同步到这里；预览条上改联网档位只对那个文件本次运行有效，不写这里。
 */
export function HtmlPreviewSettingsSection() {
  const { t } = useTranslation("settings");
  const { t: te } = useTranslation("editor");
  const runRaw = useUiPreferences((s) => s.values[PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS]);
  const networkRaw = useUiPreferences((s) => s.values[PREF_KEY_HTML_PREVIEW_NETWORK]);
  const setPref = useUiPreferences((s) => s.set);
  const runScripts = runRaw !== RUN_SCRIPTS_PREF.OFF;
  const options = HTML_PREVIEW_NETWORK_ORDER.map((value) => ({
    value,
    label: te(NETWORK_NAME_KEY[value]),
  }));
  return (
    <SettingsSection title={t("htmlPreview.title")}>
      <SettingsToggleRow
        title={t("htmlPreview.runScripts")}
        description={t("htmlPreview.runScriptsDesc")}
        checked={runScripts}
        onChange={(on) =>
          setPref(
            PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS,
            on ? RUN_SCRIPTS_PREF.ON : RUN_SCRIPTS_PREF.OFF,
          )
        }
      />
      <SettingsSelectRow<HtmlPreviewNetwork>
        title={t("htmlPreview.network")}
        description={
          <SettingsDescMore
            text={t("htmlPreview.networkDesc")}
            title={t("htmlPreview.network")}
            detail={t("htmlPreview.networkDescDetail")}
          />
        }
        value={parseHtmlPreviewNetwork(networkRaw)}
        options={options}
        onChange={(value) => setPref(PREF_KEY_HTML_PREVIEW_NETWORK, value)}
        disabled={!runScripts}
        ariaLabel={t("htmlPreview.network")}
      />
    </SettingsSection>
  );
}
