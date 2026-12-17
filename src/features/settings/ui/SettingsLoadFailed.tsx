import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "./settingsStyles";

/**
 * 设置项读取失败时放在 `SettingsSection` 里的一行：说明读不到、附原因和「重试」。
 *
 * 读失败不能静默吞掉：控件要么一直「加载中」，要么悄悄禁用，要么整节消失，用户只会以为
 * 功能坏了或没有这项设置。
 */
export function SettingsLoadFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { t } = useTranslation("settings");
  return (
    <div className="px-4 py-3.5">
      <InlineAlert
        tone="danger"
        role="alert"
        actions={
          <button type="button" onClick={onRetry} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
            {t("page.loadFailed.retry")}
          </button>
        }
      >
        {t("page.loadFailed.message", { error })}
      </InlineAlert>
    </div>
  );
}
