import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import { PLUGIN_PAGES_LOG_TAG, PLUGIN_PROFILE_ICON_PX } from "./constants";
import type { PluginProfileEntry } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import { pluginOwnerLabel } from "./pluginSurfaceLabels";
import { openProfileMenuEntry } from "./profileMenuRouting";

export interface PluginProfileItemsProps {
  /** 点了任一菜单项后由上层收起账户菜单。 */
  onItemSelect: () => void;
}

const ROW_CLASS = "flex w-full items-center gap-3 px-3 py-2 text-body";
const MENU_ROW_CLASS = `${ROW_CLASS} pl-10 text-sidebar transition-colors hover:bg-surface-hover hover:text-sidebar-hover`;

/**
 * 开窗菜单项已在目录阶段过滤；既无菜单又无状态的项只剩一个点不动的标题，
 * 不显示。状态稍后由插件写入时再出现。
 */
function isProfileEntryVisible(entry: PluginProfileEntry, status: string | undefined): boolean {
  return entry.menu.length > 0 || Boolean(status);
}

function ProfileItem({
  entry,
  status,
  onItemSelect,
}: {
  entry: PluginProfileEntry;
  status: string | undefined;
  onItemSelect: () => void;
}) {
  const { t, i18n } = useTranslation("shell");
  const pluginName = pluginOwnerLabel(entry, i18n.language);

  return (
    <div data-plugin-profile-item={entry.key} title={pluginName}>
      <div className={`${ROW_CLASS} text-fg`}>
        <PluginIcon
          pluginId={entry.pluginId}
          hasIcon={entry.hasIcon}
          sizePx={PLUGIN_PROFILE_ICON_PX}
          alt={pluginName}
        />
        <span className="min-w-0 shrink-0 truncate font-medium">{entry.item.label}</span>
        {status ? (
          // 状态文字只作为文本节点渲染：插件给的 `<b>` 之类原样显示为字符，绝不解析。
          <span
            data-plugin-profile-status
            aria-label={t("pluginProfile.statusLabel")}
            className="ml-auto min-w-0 truncate text-caption text-fg-muted"
          >
            {status}
          </span>
        ) : null}
      </div>
      {entry.menu.map((menuEntry) => (
        <button
          key={menuEntry.item.id}
          type="button"
          role="menuitem"
          className={MENU_ROW_CLASS}
          onClick={() => {
            void openProfileMenuEntry(menuEntry).catch((error: unknown) => {
              logger.warn(`${PLUGIN_PAGES_LOG_TAG} profile menu action failed`, {
                item: entry.key,
                error: String(error),
              });
            });
            onItemSelect();
          }}
        >
          <span className="min-w-0 truncate">{menuEntry.item.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * 个人信息条里的插件项（manifest `profile_items[]`）：宿主原生渲染图标 + 标题 + 一行状态
 * 文字 + 菜单项，不嵌 iframe。插件停用 / 卸载后随目录刷新立即消失。
 */
export function PluginProfileItems({ onItemSelect }: PluginProfileItemsProps) {
  const items = usePluginSurfaceCatalogStore((state) => state.catalog.profileItems);
  const statuses = usePluginSurfaceCatalogStore((state) => state.statuses);
  // 在外层算可见性：全部项都被隐藏时连带分隔线的容器一起不渲染。
  const visible = items.filter((entry) => isProfileEntryVisible(entry, statuses[entry.key]));
  if (visible.length === 0) return null;
  return (
    <div data-plugin-profile-items className="border-t border-line py-1">
      {visible.map((entry) => (
        <ProfileItem
          key={entry.key}
          entry={entry}
          status={statuses[entry.key]}
          onItemSelect={onItemSelect}
        />
      ))}
    </div>
  );
}
