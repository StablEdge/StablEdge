import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { DangerConfirmDialog } from "../../../../shared/ui/DangerConfirmDialog";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useBrowserHistoryStore } from "../../../../stores/browserHistoryStore";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SettingsActionButton, SettingsSection, SettingsToggleRow } from "../../ui/SettingsRows";
import { SETTINGS_DANGER_BUTTON_CLASS } from "../../ui/settingsStyles";

/** 清除维度勾选项；对齐宿主 `BrowserDataClearKinds` + 独立的历史清除通道。 */
interface ClearKinds {
  cache: boolean;
  cookies: boolean;
  history: boolean;
}

const DEFAULT_CLEAR_KINDS: ClearKinds = { cache: true, cookies: false, history: false };
const DONE_HIDE_MS = 3000;

/**
 * 设置页「浏览器」Tab 的清除数据区块：缓存 / Cookie / 浏览历史三选一或组合清除。
 * 选项用设置页统一开关（V5）；点「立即清除」先居中确认（X3），确认后才真正清除。
 * 12-01：页上只有这一节，不再挂与页名同名的标题；「打开要清除的类型后点击清除」是废话，删掉。
 */
export function BrowserClearDataSection() {
  const { t } = useTranslation("settings");
  const clearHistory = useBrowserHistoryStore((s) => s.clear);
  const [kinds, setKinds] = useState<ClearKinds>(DEFAULT_CLEAR_KINDS);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setKind = (key: keyof ClearKinds, next: boolean) =>
    setKinds((s) => ({ ...s, [key]: next }));
  const nothingSelected = !kinds.cache && !kinds.cookies && !kinds.history;

  const handleClear = async () => {
    if (nothingSelected) return;
    setClearing(true);
    setDone(false);
    setError(null);
    try {
      if (kinds.cache || kinds.cookies) {
        await invokeCmd(CMD.BROWSER_DATA_CLEAR, {
          kinds: { cache: kinds.cache, cookies: kinds.cookies },
          scopeToken: requireAccountScopeToken(),
        });
      }
      if (kinds.history) await clearHistory();
      setDone(true);
      setTimeout(() => setDone(false), DONE_HIDE_MS);
    } catch (e) {
      setError(t("browser.clearData.failed", { error: String(e) }));
    } finally {
      setClearing(false);
      setConfirming(false);
    }
  };

  const toggleRow = (key: keyof ClearKinds, title: string, desc: string) => (
    <SettingsToggleRow
      title={title}
      description={desc}
      checked={kinds[key]}
      onChange={(next) => setKind(key, next)}
    />
  );

  return (
    <SettingsSection>
      {toggleRow("cache", t("browser.clearData.cache.title"), t("browser.clearData.cache.desc"))}
      {toggleRow(
        "cookies",
        t("browser.clearData.cookies.title"),
        t("browser.clearData.cookies.desc"),
      )}
      {toggleRow(
        "history",
        t("browser.clearData.history.title"),
        t("browser.clearData.history.desc"),
      )}
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <span className="min-w-0 flex-1 text-caption text-fg-subtle" aria-live="polite">
          {done ? t("browser.clearData.done") : null}
        </span>
        <SettingsActionButton
          className={SETTINGS_DANGER_BUTTON_CLASS}
          onClick={() => setConfirming(true)}
          disabled={clearing || nothingSelected}
        >
          {clearing ? <RingSpinner size={14} /> : t("browser.clearData.action")}
        </SettingsActionButton>
      </div>
      {error && (
        <div className="px-4 pb-3.5">
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        </div>
      )}
      {confirming && (
        <DangerConfirmDialog
          title={t("browser.clearData.confirm.title")}
          body={
            <>
              <span className="block">{t("browser.clearData.confirm.body")}</span>
              {kinds.cookies ? (
                <span className="block">{t("browser.clearData.confirm.cookiesNote")}</span>
              ) : null}
            </>
          }
          unaffected={t("browser.clearData.confirm.unaffected")}
          confirmLabel={t("browser.clearData.confirm.action")}
          busy={clearing}
          onConfirm={() => void handleClear()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </SettingsSection>
  );
}
