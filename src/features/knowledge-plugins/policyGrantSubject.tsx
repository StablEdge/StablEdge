import { PLUGIN_SOURCE_BUILTIN } from "../../entities/knowledge-plugin/constants";
import { pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PolicyGrantSubject } from "../plugin-workers/PluginWorkerDialogs";
import { PluginIcon } from "./PluginIcon";

const SUBJECT_ICON_PX = 40;

/** 执行策略授权弹窗里的插件身份：显示名、图标，以及来源能否核实（内置或带签名即可核实）。 */
export function policyGrantSubject(plugin: KnowledgePlugin, appLocale: string): PolicyGrantSubject {
  const name = pluginDisplayName(plugin, appLocale);
  return {
    name,
    icon: (
      <PluginIcon
        pluginId={plugin.pluginId}
        hasIcon={plugin.hasIcon}
        sizePx={SUBJECT_ICON_PX}
        alt={name}
      />
    ),
    unverified: plugin.source !== PLUGIN_SOURCE_BUILTIN && plugin.signed !== true,
  };
}
