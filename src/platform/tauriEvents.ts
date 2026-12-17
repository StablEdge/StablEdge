/**
 * Tauri **原生 webview 事件**字典（`tauri://*`）。
 *
 * 与 `EVENT.HOST` / `EVENT.UI` 的区分：
 * - `EVENT.HOST` / `EVENT.UI` 属 `docs/events.md` 登记的**业务**事件，契约由仓库控制；
 * - `TAURI_EVENT.*` 由 Tauri SDK 内建发出（webview 运行期触发），契约由 Tauri 版本
 *   控制，**不进** `docs/events.md`。仅限 `tauri://*` 命名空间。
 *
 * 新增 Tauri 原生事件时：先确认 `@tauri-apps/api/event` 的 `TauriEvent` 枚举里是否
 * 已登记、字面量值是否保持稳定，再把常量加到本字典。业务文件一律经
 * `listenTauriEvent` 收敛，不直引 `@tauri-apps/api/event`（详见 `listen.ts` doc）。
 */
export const TAURI_EVENT = {
  /** 拖拽进入 webview。payload 见 `TauriDragEnterEvent`。 */
  DRAG_ENTER: "tauri://drag-enter",
  /** 拖拽在 webview 内移动。payload 见 `TauriDragOverEvent`（仅 position）。 */
  DRAG_OVER: "tauri://drag-over",
  /** 拖拽离开 webview。无 payload。 */
  DRAG_LEAVE: "tauri://drag-leave",
  /** 拖拽在 webview 内释放。payload 含 `paths`。 */
  DRAG_DROP: "tauri://drag-drop",
} as const;

export type TauriEventName = (typeof TAURI_EVENT)[keyof typeof TAURI_EVENT];

/** `tauri://drag-enter` payload（Tauri 文档当前字段形态；字段可能随版本调整）。 */
export interface TauriDragEnterEvent {
  paths?: string[];
  position?: { x: number; y: number };
}

/** `tauri://drag-over` payload；悬停过程只带物理像素坐标。 */
export interface TauriDragOverEvent {
  position?: { x: number; y: number };
}

/** `tauri://drag-leave` payload（Tauri 当前未附带业务字段）。 */
export type TauriDragLeaveEvent = Record<string, unknown>;

/** `tauri://drag-drop` payload。 */
export interface TauriDragDropEvent {
  paths?: string[];
  position?: { x: number; y: number };
}

/** `TAURI_EVENT.*` → payload 类型映射。与 `HostEventPayloadMap` / `UiEventPayloadMap` 对偶。 */
export interface TauriEventPayloadMap {
  [TAURI_EVENT.DRAG_ENTER]: TauriDragEnterEvent;
  [TAURI_EVENT.DRAG_OVER]: TauriDragOverEvent;
  [TAURI_EVENT.DRAG_LEAVE]: TauriDragLeaveEvent;
  [TAURI_EVENT.DRAG_DROP]: TauriDragDropEvent;
}
