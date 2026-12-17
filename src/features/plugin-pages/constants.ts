import type { SidebarTab } from "../../components/Layout/layoutPrefs";

/** 插件整页在主布局里的一级页面标识（与 `layoutPrefs.SIDEBAR_TABS` 中的项一致）。 */
export const PLUGIN_PAGE_TAB = "plugin-page" as const satisfies SidebarTab;

/** 插件页不可用（停用 / 卸载 / 权限收回）时回到的默认页。 */
export const PLUGIN_PAGE_FALLBACK_TAB = "chat" as const satisfies SidebarTab;

/**
 * UI 偏好键：用户在设置里隐藏的插件导航入口，值为 JSON 字符串数组（元素为
 * {@link pluginContributionKey} 的结果）。存在 `user.ui_prefs_db`，按账号隔离。
 */
export const PREF_KEY_PLUGIN_NAV_HIDDEN = "layout.pluginNavHidden";

/** UI 偏好键：上次打开的插件页（重启后 `layout.activePage = plugin-page` 时据此恢复）。 */
export const PREF_KEY_ACTIVE_PLUGIN_PAGE = "layout.activePluginPage";

/** manifest `contributions.pages[]` 每个插件最多 1 项（schema maxItems 同值）。 */
export const PLUGIN_PAGES_PER_PLUGIN = 1;

/** manifest `contributions.profile_items[]` 每个插件最多 2 项。 */
export const PLUGIN_PROFILE_ITEMS_PER_PLUGIN = 2;

/** 每个信息条项最多 6 个菜单项。 */
export const PLUGIN_PROFILE_MENU_ITEMS_PER_ITEM = 6;

/** 插件状态 / 状态生效所需的记录状态。 */
export const PLUGIN_RECORD_STATUS_ENABLED = "enabled";

/** `PluginSurfaceRef.kind` 取值（与 `generated/commands.ts` 的 `PluginSurfaceKind` 一致）。 */
export const PLUGIN_SURFACE_REF_KIND = {
  WORKSPACE: "workspace",
  WINDOW: "window",
  PAGE: "page",
} as const;

/** 插件贡献项复合键的分隔符（plugin_id 含 `.`，localId 只含 `[a-z0-9_-]`，`:` 不会冲突）。 */
export const PLUGIN_CONTRIBUTION_KEY_SEPARATOR = ":";

/** 一级导航里插件图标的边长，与内置入口的 lucide 图标对齐。 */
export const PLUGIN_NAV_ICON_PX = 18;

/** 信息条项图标边长。 */
export const PLUGIN_PROFILE_ICON_PX = 18;

/** `profile.set_status` 状态文字上限（字符数，按码点计；与 bridge schema maxLength 一致）。 */
export const PLUGIN_PROFILE_STATUS_MAX_CHARS = 48;

/** 同一信息条项两次 `profile.set_status` 之间的最短间隔；更快的调用返回限流错误。 */
export const PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS = 500;

/** 插件列表兜底轮询周期（权限开关不一定发生命周期事件）。 */
export const PLUGIN_SURFACE_CATALOG_POLL_MS = 30_000;

/** 打开整页会话失败时给 `onRequestError` 以外的日志标签。 */
export const PLUGIN_PAGES_LOG_TAG = "[plugin-pages]";
