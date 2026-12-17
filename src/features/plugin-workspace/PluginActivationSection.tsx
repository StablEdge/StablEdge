import { Check } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import { usePluginActivationStore } from "./pluginActivationStore";
import { activatableLabel } from "./pluginWorkspaceLabels";
import type { PluginActivationItem } from "./usePluginActivation";

/** 「插件」菜单里的无界面插件：按需的点一下接入 / 移出当前对话，常驻的只展示状态。 */
export function PluginActivationSection({
  items,
  threadKey,
}: {
  items: PluginActivationItem[];
  threadKey: string;
}) {
  const { t, i18n } = useTranslation("workspace");
  const toggleForThread = usePluginActivationStore((state) => state.toggleForThread);
  if (items.length === 0) return null;
  return (
    <section className="border-t border-line pt-2 mt-2">
      <p className="px-2 py-1 text-caption font-medium text-fg">
        {t("pluginWorkspace.activation.title")}
      </p>
      <p className="px-2 pb-1 text-micro text-fg-muted">{t("pluginWorkspace.activation.hint")}</p>
      <div className="max-h-56 space-y-1 overflow-y-auto">
        {items.map(({ plugin, mode, active }) => {
          const resident = mode === "resident";
          return (
            <button
              key={plugin.pluginId}
              type="button"
              role="menuitemcheckbox"
              aria-checked={active}
              disabled={resident}
              onClick={() => toggleForThread(threadKey, plugin.pluginId)}
              title={resident ? t("pluginWorkspace.activation.residentHint") : undefined}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent"
            >
              <PluginIcon pluginId={plugin.pluginId} hasIcon={plugin.hasIcon} sizePx={28} />
              <span className="min-w-0 flex-1 truncate text-body text-fg">
                {activatableLabel(plugin, i18n.language)}
              </span>
              {resident && (
                <span className="shrink-0 rounded-full bg-success-soft px-1.5 py-0.5 text-micro font-medium text-success">
                  {t("pluginWorkspace.activation.resident")}
                </span>
              )}
              {active ? <Check size={14} className="shrink-0 text-brand-500" /> : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}
