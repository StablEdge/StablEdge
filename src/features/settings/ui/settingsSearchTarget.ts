/**
 * 设置页搜索跳转的「替身」位置：有的词条是一类操作（如项目页的归档、删除，都在右键菜单里），
 * 页面上找不到同名文字。给承载这些操作的元素挂上这个属性，搜到后就高亮它。
 *
 * 值是词条译文，多条用换行分隔；`SettingsPage` 先按文字找行，找不到再找这个属性。
 */
export const SETTINGS_SEARCH_TARGET_ATTR = "data-settings-search-target";

const SEPARATOR = "\n";

export function settingsSearchTarget(titles: readonly string[]): Record<string, string> {
  return { [SETTINGS_SEARCH_TARGET_ATTR]: titles.join(SEPARATOR) };
}

/** 面板里挂了这条词条的元素；没有时为 `null`。 */
export function findSearchTarget(panel: HTMLElement, title: string): HTMLElement | null {
  for (const element of panel.querySelectorAll<HTMLElement>(`[${SETTINGS_SEARCH_TARGET_ATTR}]`)) {
    const titles = element.getAttribute(SETTINGS_SEARCH_TARGET_ATTR)?.split(SEPARATOR) ?? [];
    if (titles.includes(title)) return element;
  }
  return null;
}
