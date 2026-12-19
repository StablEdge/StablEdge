import { hostHasEntry } from "./hostPages";
import {
  settingsGroupTitleKey,
  settingsPageTitleKey,
  visibleSettingsGroups,
  type SettingsGroupId,
  type SettingsPageId,
} from "./navigation";

type Translate = (key: string) => string;

/**
 * 设置搜索的一条结果。设置页内搜索和顶部全局搜索共用这一份：
 * - `group`：只命中分组名，跳到这一组的第一页；
 * - `page`：命中页名或旧页签名（如「岛」「接入」）；
 * - `item`：命中页上登记的小节 / 行标题，跳过去后按 `title` 在页里找到那一行高亮。
 */
export interface SettingsSearchHit {
  kind: "group" | "page" | "item";
  /** 结果列表内唯一。 */
  key: string;
  page: SettingsPageId;
  group: SettingsGroupId;
  title: string;
  groupTitle: string;
  /** 只有一页的分组（关于）没有二级页名，这里为空串。 */
  pageTitle: string;
}

function contains(value: string, needle: string): boolean {
  return value.toLowerCase().includes(needle);
}

/**
 * 空查询只列各分组；有查询时分组名、页名（含旧页签名）、词条各自比对。只命中分组名时
 * 给分组本身，不把下面的页全部带出来——否则搜「浏览器」会刷出一整屏。标题命中的排前面。
 */
export function searchSettingsEntries(
  query: string,
  translate: Translate,
  hideTeamOnly: boolean,
): SettingsSearchHit[] {
  const needle = query.trim().toLowerCase();
  const hits: SettingsSearchHit[] = [];
  for (const group of visibleSettingsGroups(hideTeamOnly)) {
    const groupTitle = translate(settingsGroupTitleKey(group.id));
    const single = group.pages.length === 1;
    if (!needle || contains(groupTitle, needle)) {
      hits.push({
        kind: "group",
        key: `group:${group.id}`,
        page: group.pages[0].id,
        group: group.id,
        title: groupTitle,
        groupTitle,
        pageTitle: "",
      });
    }
    if (!needle) continue;
    for (const page of group.pages) {
      const pageTitle = single ? "" : translate(settingsPageTitleKey(page.id));
      const base = { page: page.id, group: group.id, groupTitle, pageTitle };
      const aliases = page.legacy.map((key) => translate(`nav.${key}`));
      if (!single && [pageTitle, ...aliases].some((label) => contains(label, needle))) {
        hits.push({ ...base, kind: "page", key: `page:${page.id}`, title: pageTitle });
      } else if (single && aliases.some((label) => contains(label, needle))) {
        // 只有一页的分组：分组名已经比过了，这里只补旧页签名的命中。
        if (!contains(groupTitle, needle)) {
          hits.push({ ...base, kind: "group", key: `group:${group.id}`, title: groupTitle });
        }
      }
      for (const searchKey of page.search) {
        // 本系统不显示的小节（`hostPages.ts`）不进结果：跳过去也找不到那一行。
        if (!hostHasEntry(searchKey)) continue;
        const title = translate(searchKey);
        if (!contains(title, needle) || title === pageTitle) continue;
        hits.push({ ...base, kind: "item", key: `${page.id}:${searchKey}`, title });
      }
    }
  }
  if (!needle) return hits;
  const titled = hits.filter((hit) => contains(hit.title, needle));
  const rest = hits.filter((hit) => !contains(hit.title, needle));
  return [...titled, ...rest];
}

/** 结果行第二行：「分组 › 页」，只有一页的分组只写分组名。 */
export function settingsHitPath(hit: SettingsSearchHit): string {
  return hit.pageTitle ? `${hit.groupTitle} › ${hit.pageTitle}` : hit.groupTitle;
}
