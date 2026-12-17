import { useTranslation } from "react-i18next";
import type { SidebarTab } from "../../components/Layout/layoutPrefs";
import { sidebarNavRowClass } from "../../components/Layout/sidebarNavItems";
import { PluginIcon } from "../knowledge-plugins/PluginIcon";
import { PLUGIN_NAV_ICON_PX, PLUGIN_PAGE_TAB } from "./constants";
import {
  selectActivePluginPageKey,
  usePluginSurfaceCatalogStore,
} from "./pluginSurfaceCatalogStore";
import { pluginOwnerLabel, pluginPageTitle } from "./pluginSurfaceLabels";
import { usePluginSurfaceController } from "./usePluginSurfaceController";
import { useVisiblePluginPages } from "./useVisiblePluginPages";

/** 悬浮面板的行样式由它自己定义，这里只接收，保证与内置入口逐行对齐。 */
export interface PluginNavFloatingStyle {
  rowClassName: string;
  highlightClassName: (active: boolean) => string;
}

export interface PluginNavEntriesProps {
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
  /** 停靠侧栏：是否展开（图标 + 文字）；收起时只留图标。 */
  expanded: boolean;
  /** 给出时按悬浮面板形态渲染（只有文字）。 */
  floating?: PluginNavFloatingStyle;
}

function PluginNavRows({ activeTab, setActiveTab, expanded, floating }: PluginNavEntriesProps) {
  const { t, i18n } = useTranslation("shell");
  const pages = useVisiblePluginPages();
  const activeKey = usePluginSurfaceCatalogStore(selectActivePluginPageKey);
  const openPage = usePluginSurfaceCatalogStore((state) => state.openPage);

  return pages.map((entry) => {
    const active = activeTab === PLUGIN_PAGE_TAB && activeKey === entry.key;
    const label = pluginPageTitle(entry, i18n.language);
    // 提示里始终带上插件名与「插件」字样：入口与内置菜单同列，防止插件拿标题冒充宿主功能。
    const hint = t("pluginNav.entryHint", {
      title: label,
      plugin: pluginOwnerLabel(entry, i18n.language),
    });
    const select = () => {
      openPage(entry.key);
      setActiveTab(PLUGIN_PAGE_TAB);
    };
    if (floating) {
      return (
        <button
          key={entry.key}
          data-plugin-nav-entry={entry.key}
          onClick={select}
          title={hint}
          className={floating.rowClassName}
        >
          <span className={floating.highlightClassName(active)}>{label}</span>
        </button>
      );
    }
    return (
      <button
        key={entry.key}
        data-plugin-nav-entry={entry.key}
        onClick={select}
        className={sidebarNavRowClass(active, expanded)}
        title={expanded ? hint : label}
      >
        <PluginIcon
          pluginId={entry.pluginId}
          hasIcon={entry.hasIcon}
          sizePx={PLUGIN_NAV_ICON_PX}
          alt={label}
        />
        {expanded && <span className="truncate whitespace-nowrap">{label}</span>}
      </button>
    );
  });
}

/**
 * 停靠侧栏里的插件入口。停靠侧栏在主窗口里常驻，所以插件目录刷新、`profile.set_status`
 * 注册与「插件页消失后回到默认页」的控制器也挂在这里（整个主窗口只此一份）。
 */
export function PluginNavEntries(props: PluginNavEntriesProps) {
  usePluginSurfaceController(props.activeTab, props.setActiveTab);
  return <PluginNavRows {...props} floating={undefined} />;
}

/** 悬浮面板里的插件入口：只渲染，不挂控制器。 */
export function PluginNavFloatingEntries(props: PluginNavEntriesProps) {
  return <PluginNavRows {...props} />;
}
