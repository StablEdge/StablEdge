/**
 * 项目文件监听（0.4.5 任务 34-4）：宿主 `fs_watch/` 推送增量，文件树只刷新受影响目录。
 * 开关在设置「通用 › 对话」里（`PREF_KEY_FS_WATCH_ENABLED`），关闭后回到 34-3 的刷新方式。
 */
export { FS_WATCH_PREF_OFF, FS_WATCH_PREF_ON, PREF_KEY_FS_WATCH_ENABLED } from "./constants";
export { dispatchFsWatchChange, isFsWatchEnabled, watchTreeRoot } from "./fsWatchTracker";
export { useTreeRootWatch, type TreeRootWatchHandlers } from "./useTreeRootWatch";
