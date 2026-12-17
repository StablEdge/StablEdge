import { BROWSER_NEW_TAB_URL } from "./constants";
import type { HomeWebsiteShortcut } from "./editorHomeTypes";
export type { HomeWebsiteShortcut } from "./editorHomeTypes";

/** 用户新增主页配置项 id 前缀。 */
export const HOME_CUSTOM_ITEM_ID_PREFIX = "custom";

/** 新配置项的默认 URL。 */
export const HOME_DEFAULT_SHORTCUT_URL = "https://";

/** 主页常用网站最多展示卡片数。 */
export const HOME_WEBSITE_CARD_MAX = 16;

/** 主页快捷文件模板。 */
export interface HomeFileShortcut {
  id: string;
  label: string;
  fileName: string;
  content: string;
}

/** 主页快捷新标签入口。 */
export interface HomeTabShortcut {
  id: string;
  label: string;
  url: string;
}

/** 单个用户画像在 tap.db 中的可编辑字段。 */
export interface HomeProfileConfig {
  id: string;
  pinnedSites: HomeWebsiteShortcut[];
  hiddenSiteKeys: string[];
  mixGlobalStats: boolean;
}

/** tap.db 中的主页配置快照（profile-aware）。 */
export interface HomeTapConfig {
  activeProfileId: string;
  /** 首次安装登记后锁定，不允许再切换画像。 */
  profileRegistered: boolean;
  /** 站点 favicon 缓存，key = `siteClusterKey(url)`；供固定网站与统计推荐共用。 */
  siteIcons: Record<string, string>;
  profiles: HomeProfileConfig[];
  fileShortcuts: HomeFileShortcut[];
  tabShortcuts: HomeTabShortcut[];
}

/** 默认快捷文件模板。 */
export const DEFAULT_HOME_FILE_SHORTCUTS: HomeFileShortcut[] = [
  {
    id: "markdown-note",
    label: "Markdown 笔记",
    fileName: "note.md",
    content: "# 新笔记\n\n",
  },
  {
    id: "typescript-file",
    label: "TypeScript 文件",
    fileName: "index.ts",
    content: "export {};\n",
  },
  {
    id: "text-file",
    label: "文本文件",
    fileName: "scratch.txt",
    content: "",
  },
];

/** 默认快捷新标签入口。 */
export const DEFAULT_HOME_TAB_SHORTCUTS: HomeTabShortcut[] = [
  { id: "blank", label: "空白网页标签", url: BROWSER_NEW_TAB_URL },
  { id: "github", label: "GitHub 标签", url: "https://github.com" },
  { id: "docs", label: "MDN 标签", url: "https://developer.mozilla.org" },
];

import { DEFAULT_PROFILE_ID, HOME_PROFILE_DEFINITIONS } from "./profileConfig";

function defaultProfilesFromDefinitions(): HomeProfileConfig[] {
  return HOME_PROFILE_DEFINITIONS.map((def) => ({
    id: def.id,
    pinnedSites: def.seedSites,
    hiddenSiteKeys: [],
    mixGlobalStats: def.mixGlobalStats,
  }));
}

export const DEFAULT_HOME_TAP_CONFIG: HomeTapConfig = {
  activeProfileId: DEFAULT_PROFILE_ID,
  profileRegistered: false,
  siteIcons: {},
  profiles: defaultProfilesFromDefinitions(),
  fileShortcuts: DEFAULT_HOME_FILE_SHORTCUTS,
  tabShortcuts: DEFAULT_HOME_TAB_SHORTCUTS,
};
