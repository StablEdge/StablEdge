import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Hammer } from "../../shared/ui/icons";
import { logger } from "../../platform/log";
import { usePluginStudioMode } from "./usePluginStudioMode";

/** 插件下拉底部的插件创作模式开关；与设置页「插件创作」面板同一份配置。 */
export function PluginStudioToggle() {
  const { t } = useTranslation("chat");
  const { ready, enabled, enter, exit } = usePluginStudioMode();
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      await (enabled ? exit() : enter());
    } catch (error) {
      logger.warn("plugin studio mode toggle failed", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      disabled={!ready || busy}
      onClick={() => void toggle()}
      title={t(enabled ? "studio.exitHint" : "studio.enterHint")}
      className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-50"
      data-testid="plugin-studio-toggle"
    >
      <Hammer size={14} className="shrink-0 text-fg-subtle" />
      <span className="min-w-0 flex-1 truncate text-fg">{t("studio.label")}</span>
      <span
        className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${
          enabled ? "bg-brand-500" : "bg-line-strong"
        }`}
        aria-hidden
      >
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-switch-thumb shadow transition-[left] ${
            enabled ? "left-3.5" : "left-0.5"
          }`}
        />
      </span>
    </button>
  );
}
