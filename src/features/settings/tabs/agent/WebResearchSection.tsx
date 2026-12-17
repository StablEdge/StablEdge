import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getWebResearchPrefs,
  setWebResearchPrefs,
  type WebResearchEngine,
  type WebResearchPrefs,
} from "../../../../platform/webResearch";
import { SettingsSection, SettingsSelectRow, SettingsToggleRow } from "../../ui/SettingsRows";
import { SETTINGS_SECTION, useSettingsChanged } from "../../useSettingsChanged";

const DEFAULT_PREFS: WebResearchPrefs = {
  enabled: true,
  engine: "baidu_html",
};

function normalize(prefs: WebResearchPrefs): WebResearchPrefs {
  const engine: WebResearchEngine =
    prefs.engine === "google_html" || prefs.engine === "baidu_html" ? prefs.engine : "baidu_html";
  return { enabled: prefs.enabled, engine };
}

/** 联网检索开关与搜索入口配置；读写失败交由调用方统一展示。 */
export function WebResearchSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [prefs, setPrefs] = useState<WebResearchPrefs>(DEFAULT_PREFS);
  const [saving, setSaving] = useState(false);
  // 终端 `/settings web_research` 改了就加一，触发重读。
  const [revision, setRevision] = useState(0);
  useSettingsChanged([SETTINGS_SECTION.WEB_RESEARCH], () => setRevision((n) => n + 1));

  useEffect(() => {
    void getWebResearchPrefs()
      .then((value) => setPrefs(normalize(value)))
      .catch(() => {
        /* 读失败保持默认开启，与宿主兜底一致 */
      });
  }, [revision]);

  const persist = async (next: WebResearchPrefs) => {
    setSaving(true);
    try {
      setPrefs(normalize(await setWebResearchPrefs(next)));
    } catch (e) {
      onError(t("agent.webResearch.saveFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection>
      <SettingsToggleRow
        title={t("agent.webResearch.title")}
        description={t("agent.webResearch.desc")}
        checked={prefs.enabled}
        disabled={saving}
        onChange={() => void persist({ ...prefs, enabled: !prefs.enabled })}
      />
      <SettingsSelectRow
        title={t("agent.webResearch.engine.title")}
        value={prefs.engine as WebResearchEngine}
        disabled={saving || !prefs.enabled}
        options={[
          { value: "baidu_html" as const, label: "Baidu" },
          { value: "google_html" as const, label: "Google" },
        ]}
        onChange={(engine) => void persist({ ...prefs, engine })}
      />
    </SettingsSection>
  );
}
