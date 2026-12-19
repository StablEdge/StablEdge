import { MOD_KEY } from "../../i18n/modKey";
import { hostHasPlugins } from "../../platform/hostPlugins";

/**
 * 全局搜索弹窗的快捷键：`workspace-search/dispatch` 里 Mod+Shift+F 总是打开它；
 * Mod+F 按当前聚焦栏分发，只有落到「全局对话」时才打开它，所以提示只写 Mod+Shift+F。
 */
export const CONVERSATION_SEARCH_SHORTCUT: readonly string[] = [MOD_KEY, "Shift", "F"];

export const SEARCH_DEBOUNCE_MS = 200;
export const RECENT_PROJECTS_MAX = 3;
export const INITIAL_PER_GROUP = 5;
export const LOAD_MORE_STEP = 10;
export const SEARCH_DAY_MS = 24 * 60 * 60 * 1000;
export const SEARCH_WEEK_DAYS = 7;
export const SEARCH_MONTH_DAYS = 30;

export const ALL_PROJECTS_FILTER_KEY = "__all_projects__";
export const GLOBAL_GROUP_KEY = "__global__";

export const SEARCH_TIME_FILTER = {
  ALL: "all",
  TODAY: "today",
  WEEK: "week",
  MONTH: "month",
} as const;

export type SearchTimeFilter = (typeof SEARCH_TIME_FILTER)[keyof typeof SEARCH_TIME_FILTER];

/** 顶部搜索的结果分栏；「全部」把各栏的前几条叠在一屏里。 */
export const SEARCH_CATEGORY = {
  ALL: "all",
  CONVERSATIONS: "conversations",
  SETTINGS: "settings",
  PLUGINS: "plugins",
  SKILLS: "skills",
} as const;

export type SearchCategory = (typeof SEARCH_CATEGORY)[keyof typeof SEARCH_CATEGORY];

export const SEARCH_CATEGORIES: readonly SearchCategory[] = [
  SEARCH_CATEGORY.ALL,
  SEARCH_CATEGORY.CONVERSATIONS,
  SEARCH_CATEGORY.SETTINGS,
  SEARCH_CATEGORY.PLUGINS,
  SEARCH_CATEGORY.SKILLS,
];

/** 本系统上显示的分栏：不开放插件的系统上没有「插件」栏；`plugins` 不传按本机判定。 */
export function visibleSearchCategories(
  plugins: boolean = hostHasPlugins(),
): readonly SearchCategory[] {
  return SEARCH_CATEGORIES.filter((category) => plugins || category !== SEARCH_CATEGORY.PLUGINS);
}

/** 「全部」栏里设置 / 插件 / 技能各自最多露出几条，其余点「查看全部」进对应分栏。 */
export const CAPABILITY_PREVIEW_MAX = 4;
