import type { TFunction } from "i18next";
import type { HomeWebsiteShortcut } from "./editorHomeTypes";

/**
 * 预置常用网站的展示名（U-17）。
 *
 * 预置站点由 `src-tauri/resources/tap.json` 首次导入 tap.db，名字按中文落盘（如「Rust 文档」），
 * 换界面语言不会跟着变。展示时按「键 + 回退」处理：站点 id 是预置的、且落盘名仍等于预置名，
 * 说明用户没改过，显示当前语言的文案；用户改过名字的照原样显示，不覆盖。
 * 名字本身各语言同形的预置站点（GitHub、MDN…）不登记。
 */
const LOCALIZED_SEED_SITES: Readonly<Record<string, { key: string; seedTitle: string }>> = {
  rust: { key: "home.defaultSite.rust.title", seedTitle: "Rust 文档" },
  yuque: { key: "home.defaultSite.yuque.title", seedTitle: "语雀" },
};

const SITE_TITLE_NAMESPACE = "editor";

function seedOf(site: Pick<HomeWebsiteShortcut, "id" | "title">) {
  const seed = LOCALIZED_SEED_SITES[site.id];
  return seed && seed.seedTitle === site.title ? seed : undefined;
}

export function pinnedSiteTitle(
  site: Pick<HomeWebsiteShortcut, "id" | "title">,
  t: TFunction,
): string {
  const seed = seedOf(site);
  return seed ? t(seed.key, { ns: SITE_TITLE_NAMESPACE, defaultValue: site.title }) : site.title;
}

/** 列表里的预置站点换成当前语言的展示名，其余原样返回。 */
export function localizePinnedSites<T extends HomeWebsiteShortcut>(
  sites: readonly T[],
  t: TFunction,
): T[] {
  return sites.map((site) => {
    const title = pinnedSiteTitle(site, t);
    return title === site.title ? site : { ...site, title };
  });
}

/**
 * 保存前的逆变换：预置站点的名字仍是当前语言的展示名（用户没改）就写回预置名，
 * 换语言后照样能按当时的语言显示；用户改过的名字原样保存。
 */
export function restorePinnedSeedTitles<T extends HomeWebsiteShortcut>(
  sites: readonly T[],
  t: TFunction,
): T[] {
  return sites.map((site) => {
    const seed = LOCALIZED_SEED_SITES[site.id];
    if (!seed || site.title === seed.seedTitle) return site;
    const shown = pinnedSiteTitle({ id: site.id, title: seed.seedTitle }, t);
    return site.title === shown ? { ...site, title: seed.seedTitle } : site;
  });
}
