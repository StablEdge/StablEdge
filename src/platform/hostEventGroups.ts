/**
 * 按领域拆出的宿主事件分组汇总（用户主题、办公室与团队、Agent 偏好、输入框截图……）。`events.ts` 已到行数上限，
 * 新分组在这里并入，`events.ts` 只展开 `GROUPED_HOST_EVENT`、继承 `GroupedHostEventPayloadMap`，
 * 调用方照旧写 `EVENT.HOST.X`。各分组的事件名值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { OS_NOTIFY_HOST_EVENT, type OsNotifyHostEventPayloadMap } from "./osNotifyEvents";
import { SCREENSHOT_HOST_EVENT, type ScreenshotHostEventPayloadMap } from "./screenshotEvents";
import { SETTINGS_HOST_EVENT, type SettingsHostEventPayloadMap } from "./settingsEvents";
import { TEAM_HOST_EVENT, type TeamHostEventPayloadMap } from "./teamEvents";
import { THEME_HOST_EVENT, type ThemeHostEventPayloadMap } from "./themeEvents";
import { UI_PREF_HOST_EVENT, type UiPrefHostEventPayloadMap } from "./uiPrefEvents";

export const GROUPED_HOST_EVENT = {
  ...THEME_HOST_EVENT, // 用户主题生效变化与导入进度，见 themeEvents.ts。
  ...TEAM_HOST_EVENT, // 终端改了办公室 / 团队 / 角色（§2.68），见 teamEvents.ts。
  ...SETTINGS_HOST_EVENT, // Agent 偏好某一组改好了（§2.69），见 settingsEvents.ts。
  ...UI_PREF_HOST_EVENT, // 宿主侧改了 UI 偏好（终端改默认 shell，§2.71），见 uiPrefEvents.ts。
  ...SCREENSHOT_HOST_EVENT, // 输入框截图会话事件（§2.72），见 screenshotEvents.ts。
  ...OS_NOTIFY_HOST_EVENT, // 渠道待批准与来信（系统通知方案 R5），见 osNotifyEvents.ts。
} as const;

/** `GROUPED_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface GroupedHostEventPayloadMap
  extends
    ThemeHostEventPayloadMap,
    TeamHostEventPayloadMap,
    SettingsHostEventPayloadMap,
    UiPrefHostEventPayloadMap,
    ScreenshotHostEventPayloadMap,
    OsNotifyHostEventPayloadMap {}
