import { SETTINGS_PAGE_IDS, settingsPageInfo, type SettingsPageId } from "../settings/navigation";

/**
 * 顶部搜索能命中的设置词条，按二级页列出。
 *
 * 真源是设置页导航树（`settings/navigation.ts` 每页的 `search`），这里只是派生出来的只读
 * 视图，方便按页断言「某一项能被搜到」。词条不在 settings 命名空间的带 `ns:` 前缀。
 */
export const SETTINGS_SEARCH_SECTIONS: Readonly<Record<SettingsPageId, readonly string[]>> =
  Object.fromEntries(SETTINGS_PAGE_IDS.map((id) => [id, settingsPageInfo(id).search])) as Record<
    SettingsPageId,
    readonly string[]
  >;
