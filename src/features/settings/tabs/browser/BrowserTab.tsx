import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import {
  DEFAULT_SEARCH_ENGINE_ID,
  PREF_KEY_BROWSER_SEARCH_ENGINE,
  SEARCH_ENGINES,
  type SearchEngineId,
} from "../../../../components/editor/constants";
import { searchEngineLabel } from "../../../../components/editor/searchEngineDisplay";
import { hostHasEntry, ISLAND_BROWSER_ENTRY } from "../../hostPages";
import { SettingsSection, SettingsSelectRow, SettingsTabLayout } from "../../ui/SettingsRows";
import { IslandBrowserSection } from "../island/IslandTab";
import { BrowserFrequentSitesSection } from "./BrowserFrequentSitesSection";
import { BrowserClearDataSection } from "./BrowserClearDataSection";
import { BrowserIdentitySection } from "./BrowserIdentitySection";
import { BrowserCredentialSection } from "./BrowserCredentialSection";
import { AgentBrowserSection } from "./AgentBrowserSection";

/**
 * 「浏览器」组：把内嵌浏览器当成普通浏览器用所需的管理入口，按设计稿分四页——搜索与
 * 常用网站、密码与身份、Agent 用浏览器、清除浏览数据。各子区块内部独立状态管理，本文件
 * 只做装配。Agent 浏览器的引擎与会话数两行只读状态挪到「高级与诊断 › 诊断」。
 */

/** 浏览器 › 搜索与常用网站。 */
export function BrowserSearchPage() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  const searchEngineId =
    (useUiPreferences((s) => s.values[PREF_KEY_BROWSER_SEARCH_ENGINE]) as SearchEngineId) ??
    DEFAULT_SEARCH_ENGINE_ID;

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <SettingsSelectRow
          title={t("browser.searchEngine.title")}
          description={t("browser.searchEngine.desc")}
          value={searchEngineId}
          options={SEARCH_ENGINES.map((engine) => ({
            value: engine.id,
            label: searchEngineLabel(engine, t),
          }))}
          onChange={(value) => setPref(PREF_KEY_BROWSER_SEARCH_ENGINE, value)}
        />
      </SettingsSection>
      <BrowserFrequentSitesSection />
    </SettingsTabLayout>
  );
}

/** 浏览器 › 密码与身份。 */
export function BrowserIdentityPage() {
  return (
    <SettingsTabLayout>
      <BrowserCredentialSection />
      <BrowserIdentitySection />
    </SettingsTabLayout>
  );
}

/**
 * 浏览器 › Agent 用浏览器：登录态策略、自有账号，以及岛里能用的浏览器（本系统做不了时不画，
 * 见 `hostPages.ts`）。
 */
export function BrowserAgentPage() {
  return (
    <SettingsTabLayout>
      <AgentBrowserSection part="main" />
      {hostHasEntry(ISLAND_BROWSER_ENTRY) && <IslandBrowserSection />}
    </SettingsTabLayout>
  );
}

/** 浏览器 › 清除浏览数据。 */
export function BrowserClearPage() {
  return (
    <SettingsTabLayout>
      <BrowserClearDataSection />
    </SettingsTabLayout>
  );
}
