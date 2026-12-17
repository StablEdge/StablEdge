/**
 * 岛（桌面球）：主窗口变形为置顶小球 / 对话胶囊。详见 `docs/island.md`。
 */
export { IslandShell } from "./IslandShell";
export { IslandSetupDialog } from "./IslandSetupDialog";
export { useIslandStore } from "./islandStore";
export { chooseIslandWorkspace, enterIsland, exitIsland } from "./islandController";
export { PREF_KEY_ISLAND_WORKSPACE, readIslandPrefs } from "./islandPrefs";
