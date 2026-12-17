import type { SyntheticEvent } from "react";
import { Trash2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { pluginDescription, pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { SkillCatalogCard } from "../../components/Skills/SkillCatalogCard";
import { CATALOG_CLAMP_TEXT_CLASS } from "../../components/Skills/catalogCardStyles";
import { PluginIcon } from "./PluginIcon";
import { PLUGIN_SOURCE_BUILTIN } from "../../entities/knowledge-plugin/constants";
import { MoreMenu, type MoreMenuItem } from "../../shared/ui/MoreMenu";
import { Switch } from "../../shared/ui/Switch";

export { PluginDetailModal } from "./PluginDetailModal";

const TYPE_CHIP_CLASS = "rounded bg-info-soft px-1.5 py-0.5 text-micro font-medium text-info";
const MENU_ICON_SIZE = 14;
const MENU_ITEM_UNINSTALL = "uninstall";

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 已安装插件卡片：与 Skill 卡片一致，只展示名称、版本、简介；底部只有启停开关和 ⋯（卸载标红）。
 * 开关跟着 `plugin.status` 走：启用时的顶栏冲突 / 本地模式确认由上层处理，用户取消后自然回到关。
 * 内置插件不能卸载，⋯ 里没有菜单项，整个 ⋯ 不渲染。
 */
export function PluginCard({
  plugin,
  domainLabel,
  busy,
  highlighted,
  onOpen,
  onToggle,
  onRemove,
}: {
  plugin: KnowledgePlugin;
  domainLabel: string;
  busy: string | null;
  /** 本次安装刚落地的插件。 */
  highlighted?: boolean;
  onOpen: () => void;
  onToggle: (plugin: KnowledgePlugin, enable: boolean) => void;
  onRemove: (plugin: KnowledgePlugin) => void;
}) {
  const { t, i18n } = useTranslation("kb");
  const { t: tSkills } = useTranslation("skills");
  const locale = i18n.language;
  const enabled = plugin.status === "enabled";
  const builtin = plugin.source === PLUGIN_SOURCE_BUILTIN;
  const description = pluginDescription(plugin, locale);
  const name = pluginDisplayName(plugin, locale);
  const menuItems: MoreMenuItem[] = builtin
    ? []
    : [
        {
          id: MENU_ITEM_UNINSTALL,
          label: t("plugins.uninstall"),
          icon: <Trash2 size={MENU_ICON_SIZE} />,
          danger: true,
          disabled: busy !== null,
          onSelect: () => onRemove(plugin),
        },
      ];

  return (
    <SkillCatalogCard
      highlighted={highlighted}
      title={name}
      subtitle={`v${plugin.version} · ${plugin.pluginId}`}
      leading={<PluginIcon pluginId={plugin.pluginId} hasIcon={plugin.hasIcon} />}
      badge={
        <span
          className={`rounded-full px-2 py-0.5 text-micro font-medium ${
            enabled ? "bg-success-soft text-success" : "bg-surface-card-control text-fg-subtle"
          }`}
        >
          {enabled ? t("plugins.status.enabled") : t("plugins.status.disabled")}
        </span>
      }
      meta={
        <p className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted`}>
          {description || t("plugins.meta.description")}
        </p>
      }
      footer={
        <>
          <div className="mr-auto flex items-center gap-2 self-center">
            <span className="rounded-md bg-surface-card-control px-2 py-0.5 text-caption font-medium text-fg-muted">
              {domainLabel}
            </span>
            {builtin && <span className={TYPE_CHIP_CLASS}>{t("plugins.builtin")}</span>}
          </div>
          <span className="flex items-center gap-1" onClick={stop} onKeyDown={stop}>
            <Switch
              size="sm"
              checked={enabled}
              disabled={busy !== null}
              onChange={(next) => onToggle(plugin, next)}
              ariaLabel={tSkills("cli.card.toggle", { name })}
            />
            {menuItems.length > 0 && (
              <MoreMenu label={tSkills("cli.card.more", { name })} items={menuItems} />
            )}
          </span>
        </>
      }
      onClick={onOpen}
    />
  );
}
