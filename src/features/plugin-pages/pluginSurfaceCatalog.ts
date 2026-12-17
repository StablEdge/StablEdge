import type {
  PluginI18n,
  PluginPageContribution,
  PluginProfileItemContribution,
  PluginProfileMenuItem,
  PluginRecord,
} from "../../generated/commands";
import {
  mapAvailablePluginWorkspaces,
  type AvailablePluginWorkspace,
} from "../plugin-workspace/pluginWorkspaceCatalog";
import {
  PLUGIN_CONTRIBUTION_KEY_SEPARATOR,
  PLUGIN_PAGES_PER_PLUGIN,
  PLUGIN_PROFILE_ITEMS_PER_PLUGIN,
  PLUGIN_PROFILE_MENU_ITEMS_PER_ITEM,
  PLUGIN_RECORD_STATUS_ENABLED,
  PLUGIN_SURFACE_REF_KIND,
} from "./constants";

/** 插件展示所需的最小身份字段（与 `pluginDisplayName` 的入参一致）。 */
export interface PluginSurfaceOwner {
  pluginId: string;
  pluginName: string;
  pluginDisplayName: string | null;
  i18n: PluginI18n | null;
  hasIcon: boolean;
}

/** 一个可进入的插件整页：manifest `pages[]` 项 + 它引用的、已授权的 workspace。 */
export interface PluginPageEntry extends PluginSurfaceOwner {
  /** `pluginId:pageId`，导航隐藏偏好与当前页偏好都用它。 */
  key: string;
  page: PluginPageContribution;
  workspace: AvailablePluginWorkspace;
}

/** 已解析目标的信息条菜单项；目标一定属于同一插件且当前可用。 */
export type PluginProfileMenuEntry =
  | { kind: "workspace"; item: PluginProfileMenuItem; workspace: AvailablePluginWorkspace }
  | { kind: "page"; item: PluginProfileMenuItem; pageKey: string };

/** 个人信息条的一项：只有图标、标题、状态文字与菜单，不嵌 iframe。 */
export interface PluginProfileEntry extends PluginSurfaceOwner {
  /** `pluginId:itemId`，状态文字按它存。 */
  key: string;
  item: PluginProfileItemContribution;
  /** 已过滤：只剩指向本插件已声明、当前可用位置的菜单项。 */
  menu: PluginProfileMenuEntry[];
}

export interface PluginSurfaceCatalog {
  pages: PluginPageEntry[];
  profileItems: PluginProfileEntry[];
}

export const EMPTY_PLUGIN_SURFACE_CATALOG: PluginSurfaceCatalog = Object.freeze({
  pages: [],
  profileItems: [],
});

export function pluginContributionKey(pluginId: string, localId: string): string {
  return `${pluginId}${PLUGIN_CONTRIBUTION_KEY_SEPARATOR}${localId}`;
}

function ownerOf(record: PluginRecord): PluginSurfaceOwner {
  const manifest = record.manifest;
  const iconId = manifest.icon?.resource_id;
  return {
    pluginId: record.plugin_id,
    pluginName: manifest.name,
    pluginDisplayName: manifest.display_name ?? null,
    i18n: manifest.i18n ?? null,
    hasIcon: Boolean(
      iconId && (manifest.contributions?.resources ?? []).some((item) => item.id === iconId),
    ),
  };
}

function findWorkspace(
  workspaces: AvailablePluginWorkspace[],
  pluginId: string,
  workspaceId: string,
): AvailablePluginWorkspace | undefined {
  return workspaces.find(
    (candidate) => candidate.pluginId === pluginId && candidate.workspace.id === workspaceId,
  );
}

/**
 * 菜单项 → 已解析目标；目标未声明、不可用或会开窗时返回 `null`（该菜单项不显示）。
 *
 * 用户 11-14 定：信息条不再提供开窗入口，窗口统一从「能力」里打开，避免同一窗口
 * 在两处各有一个开关。manifest 校验仍接受 `opens.kind = window` 与指向主窗口
 * workspace 的菜单项（老插件不必改包），这里静默忽略。
 */
function resolveMenuEntry(
  item: PluginProfileMenuItem,
  pluginId: string,
  workspaces: AvailablePluginWorkspace[],
  pages: PluginPageEntry[],
): PluginProfileMenuEntry | null {
  const { kind, id } = item.opens;
  switch (kind) {
    case PLUGIN_SURFACE_REF_KIND.WORKSPACE: {
      const workspace = findWorkspace(workspaces, pluginId, id);
      if (!workspace || workspace.launchWindowId) return null;
      return { kind, item, workspace };
    }
    case PLUGIN_SURFACE_REF_KIND.PAGE: {
      const page = pages.find((entry) => entry.pluginId === pluginId && entry.page.id === id);
      return page ? { kind, item, pageKey: page.key } : null;
    }
    default:
      return null;
  }
}

/**
 * 插件列表 → 一级导航页与个人信息条。只认已启用插件；页面要求引用的 workspace 已授权
 * `ui.workspace`（与侧栏面板同一套口径，权限收回后入口随之消失）。数量上限在这里再
 * 截一次，即使宿主校验漏网也不会多出入口。
 */
export function mapPluginSurfaceCatalog(
  records: PluginRecord[] | null | undefined,
): PluginSurfaceCatalog {
  const list = records ?? [];
  const workspaces = mapAvailablePluginWorkspaces(list);
  const enabled = list.filter((record) => record.status === PLUGIN_RECORD_STATUS_ENABLED);

  const pages = enabled.flatMap<PluginPageEntry>((record) => {
    const owner = ownerOf(record);
    return (record.manifest.contributions?.pages ?? [])
      .slice(0, PLUGIN_PAGES_PER_PLUGIN)
      .flatMap((page) => {
        const workspace = findWorkspace(workspaces, record.plugin_id, page.workspace);
        if (!workspace) return [];
        return [
          { ...owner, key: pluginContributionKey(record.plugin_id, page.id), page, workspace },
        ];
      });
  });

  const profileItems = enabled.flatMap<PluginProfileEntry>((record) => {
    const owner = ownerOf(record);
    return (record.manifest.contributions?.profile_items ?? [])
      .slice(0, PLUGIN_PROFILE_ITEMS_PER_PLUGIN)
      .map((item) => ({
        ...owner,
        key: pluginContributionKey(record.plugin_id, item.id),
        item,
        menu: item.menu
          .slice(0, PLUGIN_PROFILE_MENU_ITEMS_PER_ITEM)
          .map((menuItem) => resolveMenuEntry(menuItem, record.plugin_id, workspaces, pages))
          .filter((entry): entry is PluginProfileMenuEntry => entry !== null),
      }));
  });

  return { pages, profileItems };
}

/** 隐藏偏好的解析：非法 JSON 或非字符串元素一律忽略，回退为「全部显示」。 */
export function parseHiddenPluginNavKeys(raw: string | undefined): ReadonlySet<string> {
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((value): value is string => typeof value === "string"));
  } catch {
    return new Set();
  }
}

export function serializeHiddenPluginNavKeys(keys: Iterable<string>): string {
  return JSON.stringify([...new Set(keys)].sort());
}
