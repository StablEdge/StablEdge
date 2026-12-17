import { useTranslation } from "react-i18next";
import { MousePointer2, MousePointerClick, RefreshCw } from "../../shared/ui/icons";
import { PREF_KEY_CHAT_MODEL_PICKER_EXPAND, type ModelPickerExpand } from "../Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { emitUiEvent } from "../../platform/emit";
import { EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import {
  useMeDisabledProviderLabel,
  useRefreshMeDisabledProviders,
} from "../../features/me-core/meDisabledProviders";

/** Me 添加供应商的设置页（设置 › 模型）。 */
const ME_MODEL_SETUP_PAGE = "agent.model";

const TOOLBAR_BUTTON_CLASS =
  "flex items-center gap-1.5 rounded-chat-control px-2 py-1 text-fg-muted transition-colors hover:bg-chat-block hover:text-fg disabled:opacity-50";

/**
 * 模型级联面板顶栏：左边切换第一列的展开方式（悬停 / 点击，Q-283，记进 ui_pref），右边刷新模型。
 */
export function ModelCascaderToolbar({
  expand,
  onRefresh,
  refreshing,
}: {
  expand: ModelPickerExpand;
  onRefresh?: () => void | Promise<void>;
  refreshing: boolean;
}) {
  const { t } = useTranslation("chat");
  const setPref = useUiPreferences((s) => s.set);
  const hover = expand === "hover";
  const expandHint = t(hover ? "model.expandMode.hintHover" : "model.expandMode.hintClick");
  const refreshLabel = refreshing ? t("model.refreshing") : t("model.refresh");
  const ExpandIcon = hover ? MousePointer2 : MousePointerClick;
  return (
    <div className="mb-1 flex items-center justify-between border-b border-chat-divider pb-1">
      <button
        type="button"
        data-testid="model-cascader-expand-toggle"
        data-expand={expand}
        onClick={() => setPref(PREF_KEY_CHAT_MODEL_PICKER_EXPAND, hover ? "click" : "hover")}
        className={TOOLBAR_BUTTON_CLASS}
        aria-label={expandHint}
        title={expandHint}
      >
        <ExpandIcon size={13} />
        <span>{t(hover ? "model.expandMode.hover" : "model.expandMode.click")}</span>
      </button>
      <button
        type="button"
        disabled={refreshing || !onRefresh}
        onClick={() => void onRefresh?.()}
        className={TOOLBAR_BUTTON_CLASS}
        aria-label={refreshLabel}
        title={refreshLabel}
      >
        <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
        <span>{refreshLabel}</span>
      </button>
    </div>
  );
}

/**
 * 目录为空时面板里的内容：说清楚为什么没有模型，给出下一步。本地模型核心（Me）下主按钮是
 * 「去添加」（打开设置 › 模型），团队版是账号暂无可用模型；两档都留「刷新」。
 */
export function ModelCascaderEmpty({
  onRefresh,
  refreshing,
  setOpen,
}: {
  onRefresh?: () => void | Promise<void>;
  refreshing: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { t } = useTranslation("chat");
  const me = BUILD_CAPS.LOCAL_MODEL_CORE;
  useRefreshMeDisabledProviders(me);
  const disabled = useMeDisabledProviderLabel();
  const openSetup = () => {
    setOpen(false);
    emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: ME_MODEL_SETUP_PAGE }).catch((error: unknown) =>
      logger.warn("[model] 打开模型设置页失败:", error),
    );
  };
  return (
    <div
      data-testid="model-cascader-empty"
      className="flex w-72 max-w-full flex-col items-center gap-3 px-4 py-5 text-center"
    >
      <p className="text-body text-fg-muted">
        {!me
          ? t("errors.codes.noAvailableModels")
          : disabled
            ? t("meCore.status.providerDisabled", {
                ns: "settings",
                names: disabled.names,
                count: disabled.count,
              })
            : t("meCore.status.noModels", { ns: "settings" })}
      </p>
      <div className="flex items-center gap-2">
        {me && (
          <button
            type="button"
            data-testid="model-cascader-add"
            onClick={openSetup}
            className="rounded-chat-control bg-brand px-3 py-1 font-medium text-on-accent hover:bg-brand-hover"
          >
            {t(disabled ? "meCore.status.openSettingsEnable" : "meCore.status.openSettings", {
              ns: "settings",
            })}
          </button>
        )}
        <button
          type="button"
          disabled={refreshing || !onRefresh}
          onClick={() => void onRefresh?.()}
          className={TOOLBAR_BUTTON_CLASS}
        >
          <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
          <span>{refreshing ? t("model.refreshing") : t("model.refresh")}</span>
        </button>
      </div>
    </div>
  );
}
