import { Blocks, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { usePluginActivationStore } from "./pluginActivationStore";
import { activatableLabel } from "./pluginWorkspaceLabels";
import type { PluginActivationItem } from "./usePluginActivation";

/** 输入框上方：本条消息按需接入的无界面插件，可点掉；常驻插件不在此展示。 */
export function PluginActivationChips({
  items,
  threadKey,
}: {
  items: PluginActivationItem[];
  threadKey: string;
}) {
  const { t, i18n } = useTranslation("chat");
  const toggleForThread = usePluginActivationStore((state) => state.toggleForThread);
  return (
    <>
      {items.map(({ plugin }) => {
        const name = activatableLabel(plugin, i18n.language);
        return (
          <button
            key={plugin.pluginId}
            type="button"
            onClick={() => toggleForThread(threadKey, plugin.pluginId)}
            title={t("composer.pluginActivation.removeHint", { name })}
            className="flex items-center gap-1 rounded-full border border-plugin-chip-border bg-plugin-chip-bg px-2 py-0.5 text-caption text-plugin-chip-fg hover:bg-plugin-chip-hover"
          >
            <Blocks size={11} className="shrink-0" />
            <span className="max-w-40 truncate">{name}</span>
            <X size={11} className="shrink-0" />
          </button>
        );
      })}
    </>
  );
}
