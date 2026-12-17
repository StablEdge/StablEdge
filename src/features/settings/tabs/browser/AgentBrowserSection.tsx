import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot } from "../../../../shared/ui/icons";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { isLinuxHost } from "../../../../platform/hostPlatform";
import {
  agentBrowserLoginModes,
  clearAgentBrowserLoginChoices,
  getAgentBrowserSettings,
  setAgentBrowserLoginMode,
  type AgentBrowserBackend,
  type AgentBrowserSettings,
} from "../../../../platform/agentBrowser";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsInfoRow,
  SettingsSection,
  SettingsSelectRow,
} from "../../ui/SettingsRows";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { SETTINGS_DANGER_SLOT_BUTTON_CLASS } from "../../ui/settingsStyles";
import { AgentBrowserAccountsList } from "./AgentBrowserAccountsList";
import { SETTINGS_SECTION, useSettingsChanged } from "../../useSettingsChanged";

/** 「浏览引擎」一行的文案 key；认不出的值按系统 Edge 显示（与改动前一致）。 */
const BACKEND_LABEL_KEYS: Partial<Record<AgentBrowserBackend, string>> = {
  chrome_cdp: "browser.agent.backend.chromeCdp",
  webview2: "browser.agent.backend.webview2",
};
const DEFAULT_BACKEND_LABEL_KEY = "browser.agent.backend.edgeCdp";

/**
 * 设置页「浏览器」Tab 的 agent 浏览器区块：登录态策略三档（真相源在宿主
 * `tap_config`）、「询问」档按站点记住的选择、引擎状态只读、agent 自有账号列表。
 * 切换档位会让宿主回写 Cookie 并关停当前全部 agent 浏览器进程，因此保存期间禁用控件。
 */
/**
 * 设置页按二级页拆开渲染时只取其中一半：`main` 是登录态、已记住的网站、报错与自有账号，
 * `diagnostics` 是引擎与活动会话数两行只读状态。不传时整节照旧。
 */
export type AgentBrowserPart = "main" | "diagnostics";

export function AgentBrowserSection({ part }: { part?: AgentBrowserPart } = {}) {
  const showMain = part !== "diagnostics";
  const showDiagnostics = part !== "main";
  const { t } = useTranslation("settings");
  const [settings, setSettings] = useState<AgentBrowserSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSettings(await getAgentBrowserSettings());
    } catch {
      /* 非 Tauri 环境 / 宿主未就绪：保持空态，不打断设置页 */
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  // 终端改了登录态模式或清了记住的站点（settings_changed{section: "browser"}）：重读。
  useSettingsChanged([SETTINGS_SECTION.BROWSER], () => void refresh());

  const save = async (action: () => Promise<AgentBrowserSettings>) => {
    setSaving(true);
    setError(null);
    try {
      setSettings(await action());
    } catch (e) {
      setError(t("browser.agent.saveFailed", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  // Linux：后台浏览器是用户自己装的 Google Chrome，首版也没有「询问」这一档。
  const linux = isLinuxHost();
  const loginModes = agentBrowserLoginModes(linux);
  const askOffered = loginModes.includes("ask");
  const loginMode = settings?.loginMode ?? "auto";
  const rememberedSites = settings?.rememberedSites ?? 0;
  const backendLabel = t(
    (settings && BACKEND_LABEL_KEYS[settings.backend]) ?? DEFAULT_BACKEND_LABEL_KEY,
  );

  return (
    <SettingsSection
      // 诊断页只放运行状态：标题按诊断口径写，不重复设置页的用途说明。
      // 「Agent 用浏览器」页上不再挂几乎同名的「Agent 浏览器」小节标题（12-01）。
      title={showMain ? undefined : t("browser.agent.diagnosticsTitle")}
      description={
        showMain ? t(linux ? "browser.agent.descChrome" : "browser.agent.desc") : undefined
      }
      icon={showMain ? undefined : <Bot size={16} />}
    >
      {showMain && (
        <SettingsSelectRow
          title={t("browser.agent.loginMode.title")}
          description={
            loginMode === "ask" ? (
              <>
                {t("browser.agent.loginMode.ask.desc")}
                <SettingsLearnMore title={t("browser.agent.loginMode.ask.label")}>
                  <p>{t("browser.agent.loginMode.ask.detail")}</p>
                </SettingsLearnMore>
              </>
            ) : linux && loginMode === "auto" ? (
              t("browser.agent.loginMode.auto.descTabOnly")
            ) : (
              t(`browser.agent.loginMode.${loginMode}.desc`)
            )
          }
          value={loginMode}
          options={loginModes.map((mode) => ({
            value: mode,
            label: t(`browser.agent.loginMode.${mode}.label`),
          }))}
          disabled={saving || settings === null}
          ariaLabel={t("browser.agent.loginMode.title")}
          onChange={(next) => {
            if (next !== loginMode) void save(() => setAgentBrowserLoginMode(next));
          }}
        />
      )}
      {showMain && askOffered && (loginMode === "ask" || rememberedSites > 0) ? (
        <SettingsControlRow
          title={t("browser.agent.remembered.title")}
          description={t("browser.agent.remembered.desc", { count: rememberedSites })}
        >
          <SettingsActionButton
            className={SETTINGS_DANGER_SLOT_BUTTON_CLASS}
            disabled={saving || rememberedSites === 0}
            onClick={() => setConfirmingClear(true)}
          >
            {t("browser.agent.remembered.clear")}
          </SettingsActionButton>
        </SettingsControlRow>
      ) : null}
      {confirmingClear && (
        <DangerConfirmDialog
          title={t("browser.agent.remembered.confirmTitle")}
          body={t("browser.agent.remembered.confirmBody", { count: rememberedSites })}
          confirmLabel={t("browser.agent.remembered.clear")}
          busy={saving}
          onConfirm={() =>
            void save(clearAgentBrowserLoginChoices).finally(() => setConfirmingClear(false))
          }
          onCancel={() => setConfirmingClear(false)}
        />
      )}
      {showDiagnostics && (
        <SettingsInfoRow
          label={t("browser.agent.backend.label")}
          value={settings ? backendLabel : "…"}
        />
      )}
      {showDiagnostics && (
        <SettingsInfoRow
          label={t("browser.agent.sessions.label")}
          value={settings ? String(settings.activeSessions) : "…"}
        />
      )}
      {showMain && error ? (
        <div className="px-4 py-2">
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        </div>
      ) : null}
      {showMain && <AgentBrowserAccountsList />}
    </SettingsSection>
  );
}
