/**
 * 设置页「项目」分组的二级页（0.4.7 归档），由 `navigation.ts` 的 `SETTINGS_GROUPS` 引用。
 *
 * 字段含义见 `navigation.ts` 顶部说明；形状在那边用 `satisfies` 核对，这里只管登记，
 * 不 import `navigation.ts`。顺序就是导航里的顺序。
 */
export const PROJECTS_SETTINGS_PAGES = [
  {
    id: "projects.list",
    search: [
      "projects.search.archiveProject",
      "projects.search.restoreProject",
      "projects.search.deleteProject",
    ],
  },
  {
    id: "projects.archivedThreads",
    search: ["projects.search.restoreThread", "projects.search.purgeThread"],
  },
] as const;
