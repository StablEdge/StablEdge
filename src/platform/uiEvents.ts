/**
 * 前端内部 UI 事件（登录态、技能、设置页深链）：`@tauri-apps/api/event` 的 `emit` + `listen`。
 *
 * 与 `threadEvents.ts`、`shareEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入
 * `EVENT.UI`，payload 映射经 `interface UiEventPayloadMap extends` 合并，调用方照旧写 `EVENT.UI.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { UI_EVENT } from "../generated/ipc_constants";

export const CORE_UI_EVENT = {
  /** 登录 token 更新广播，详见 `docs/events.md` §3.1。 */
  AUTH_TOKEN_UPDATED: UI_EVENT.AUTH_TOKEN_UPDATED,
  /** 登出/登录态失效广播，详见 `docs/events.md` §3.2。 */
  AUTH_LOGOUT: UI_EVENT.AUTH_LOGOUT,
  /** 技能集合变更广播，详见 `docs/events.md` §3.3。 */
  SKILLS_CHANGED: UI_EVENT.SKILLS_CHANGED,
  /** 请求主窗口打开设置页指定 tab，详见 `docs/events.md` §3.4。 */
  OPEN_SETTINGS: UI_EVENT.OPEN_SETTINGS,
} as const;

/** `auth_token_updated` payload。 */
export interface AuthTokenUpdatedEvent {
  token: string;
}

/**
 * `auth_logout` payload。普通登出为空对象；会话被服务端判死且原因明确时带 `reason`
 * （取值见 `api/auth/passwordChanged.ts` 的 `SESSION_END_REASON`，如 `password_changed`），
 * 其它窗口据此展示同一条提示。`platform/` 不反向依赖 `api/`，这里只声明为字符串。
 */
export interface AuthLogoutEvent {
  reason?: string;
}

/** `skills_changed` payload（当前为空对象）。 */
export type SkillsChangedEvent = Record<string, never>;

/**
 * `open_settings` payload。
 *
 * 顶部搜索会深链任意 tab，故用开放字符串，由接收侧 `resolveSettingsTab` 收敛（非法值回落
 * 默认 tab）；不引用 `features/settings` 的 `SettingsTab`：`platform/` 不反向依赖 `features/`。
 */
export interface OpenSettingsEvent {
  tab: string;
}

/** `CORE_UI_EVENT.*` → payload 类型的映射，并入 `UiEventPayloadMap`。 */
export interface CoreUiEventPayloadMap {
  [CORE_UI_EVENT.AUTH_TOKEN_UPDATED]: AuthTokenUpdatedEvent;
  [CORE_UI_EVENT.AUTH_LOGOUT]: AuthLogoutEvent;
  [CORE_UI_EVENT.SKILLS_CHANGED]: SkillsChangedEvent;
  [CORE_UI_EVENT.OPEN_SETTINGS]: OpenSettingsEvent;
}
