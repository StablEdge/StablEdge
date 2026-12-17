import { requireAccountScopeToken } from "./accountScope";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

/** 宿主认的搜索入口（`src-tauri/src/web_research/prefs.rs`）；旧值由宿主读时迁移。 */
export type WebResearchEngine = "baidu_html" | "google_html";

export interface WebResearchPrefs {
  enabled: boolean;
  engine: WebResearchEngine | string;
}

export async function getWebResearchPrefs(): Promise<WebResearchPrefs> {
  return invokeCommand<WebResearchPrefs>(CMD.WEB_RESEARCH_PREFS_GET);
}

export async function setWebResearchPrefs(prefs: WebResearchPrefs): Promise<WebResearchPrefs> {
  return invokeCommand<WebResearchPrefs>(CMD.WEB_RESEARCH_PREFS_SET, {
    prefs: { enabled: prefs.enabled, engine: prefs.engine },
    scopeToken: requireAccountScopeToken(),
  });
}
