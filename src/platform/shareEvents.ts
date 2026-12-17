/**
 * 同事转发（shares）的前端内部 UI 事件。
 *
 * 与 `threadEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.UI`，
 * payload 映射经 `interface UiEventPayloadMap extends` 合并，调用方照旧写 `EVENT.UI.X`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

export const SHARE_UI_EVENT = {
  /**
   * 悬浮 IM 窗请求把某条转发引入主窗口当前对话，详见 `docs/events.md` §3.5。
   * TODO(2026-11-04 H1): ui_events 登记后改为 UI_EVENT.SHARE_IMPORT_REQUESTED。
   */
  SHARE_IMPORT_REQUESTED: "share_import_requested",
} as const;

/** `share_import_requested` payload。 */
export interface ShareImportRequestedEvent {
  share_uuid: string;
  /** 发起窗口的 label；接收方据此忽略自己发出的事件。 */
  source_window: string;
}

/** `SHARE_UI_EVENT.*` → payload 类型的映射，并入 `UiEventPayloadMap`。 */
export interface ShareUiEventPayloadMap {
  [SHARE_UI_EVENT.SHARE_IMPORT_REQUESTED]: ShareImportRequestedEvent;
}
