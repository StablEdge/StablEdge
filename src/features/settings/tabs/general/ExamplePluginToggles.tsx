import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { pluginDisplayName } from "../../../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../../../entities/knowledge-plugin/model";
import { logger } from "../../../../platform/log";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { pluginsTurnedOff, setPluginExamplePref } from "../../../chat/example-prompts/examplePrefs";
import { listPlugins } from "../../../knowledge-plugins/api";
import { PluginIcon } from "../../../knowledge-plugins/PluginIcon";
import { starterCardsLine } from "../../../knowledge-plugins/starterCardsLine";
import { SettingsToggleRow } from "../../ui/SettingsRows";

/** 开关行里插件图标的边长（px），和正文一行高。 */
const ROW_ICON_PX = 20;
const PLUGIN_STATUS_ENABLED = "enabled";
const EMPTY_ROW_CLASS = "px-4 py-3.5 text-caption text-fg-muted";

/** 已启用、声明了示例卡的插件，按展示名排；设置页每次打开读一次，读不到就当没有。 */
function useStarterCardPlugins(locale: string): KnowledgePlugin[] | null {
  const [plugins, setPlugins] = useState<KnowledgePlugin[] | null>(null);
  useEffect(() => {
    let alive = true;
    listPlugins()
      .then((items) => {
        if (alive) setPlugins(items);
      })
      .catch((error: unknown) => {
        logger.warn("[example-cards] load plugins for settings failed", error);
        if (alive) setPlugins([]);
      });
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(() => {
    if (!plugins) return null;
    return plugins
      .filter((plugin) => plugin.status === PLUGIN_STATUS_ENABLED && plugin.starterCards)
      .sort((a, b) => pluginDisplayName(a, locale).localeCompare(pluginDisplayName(b, locale)));
  }, [plugins, locale]);
}

/**
 * 设置 ›「新对话示例卡」›「显示插件提供的卡片」下面的逐个插件开关（`examples.plugin.<id>`，
 * 和卡片菜单里「不再显示「X」的卡片」是同一个键）。
 */
export function ExamplePluginToggles({ disabled }: { disabled: boolean }) {
  const { t, i18n } = useTranslation("settings");
  const { t: tKb } = useTranslation("kb");
  const locale = i18n.language;
  const plugins = useStarterCardPlugins(locale);
  const values = useUiPreferences((s) => s.values);
  const off = useMemo(() => pluginsTurnedOff(values), [values]);

  if (!plugins) return null;
  if (plugins.length === 0) {
    return (
      <p data-testid="example-plugin-empty" className={EMPTY_ROW_CLASS}>
        {t("general.chat.examples.plugins.empty")}
      </p>
    );
  }
  return (
    <>
      {plugins.map((plugin) => {
        const name = pluginDisplayName(plugin, locale);
        return (
          <SettingsToggleRow
            key={plugin.pluginId}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <PluginIcon
                  pluginId={plugin.pluginId}
                  hasIcon={plugin.hasIcon}
                  sizePx={ROW_ICON_PX}
                />
                <span className="truncate">{name}</span>
              </span>
            }
            ariaLabel={name}
            description={plugin.starterCards ? starterCardsLine(plugin.starterCards, tKb) : null}
            checked={!off.has(plugin.pluginId)}
            disabled={disabled}
            onChange={(next) => setPluginExamplePref(plugin.pluginId, next)}
          />
        );
      })}
    </>
  );
}
