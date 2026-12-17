/**
 * 设置页「连接与账号」分组的二级页，由 `navigation.ts` 的 `SETTINGS_GROUPS` 引用。
 *
 * 字段含义（`search` / `legacy` / `teamOnly`）见 `navigation.ts` 顶部说明；形状在那边用
 * `satisfies` 核对，这里只管登记，不 import `navigation.ts`。顺序就是导航里的顺序。
 */
export const CONNECT_SETTINGS_PAGES = [
  {
    id: "connect.overview",
    // 「远端控制」页（connect.remote）0.4.6 删掉了，它只有一行摘要；旧深链和上次停留落到总览。
    legacy: ["access", "remoteControl", "connect.remote"],
    search: ["connectHub.category.forge", "connectHub.category.tracker", "connectHub.category.im"],
  },
  { id: "connect.forge", search: [] },
  { id: "connect.extSources", search: ["extSource.tools.title"] },
  {
    id: "connect.secretEnv",
    legacy: ["secretEnv"],
    search: ["agent.secretEnv.title", "agent.secretEnv.remote.title"],
  },
  { id: "connect.ssh", legacy: ["remote"], search: [] },
  { id: "connect.intake", teamOnly: true, search: ["issueIntake.judgeModel.title"] },
  { id: "connect.sync", teamOnly: true, search: ["pages:issues.sync.title"] },
] as const;
