/**
 * 输入框截图（0.4.6，`screenshot_*`）的线上类型与命令 args / result 契约。
 *
 * 与 `uiThemeCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。业务代码不直接用本文件，一律经
 * `screenshot.ts`。
 *
 * 类型按契约手写（字段 snake_case，与宿主 `src-tauri/src/screenshot/types.rs` 一致），文件末尾
 * 用类型断言和生成物对一遍，宿主改了字段这里编译就报错。原始字节两头：
 * - `screenshot_overlay_frame` / `screenshot_result_take` 宿主走原始字节响应，前端拿到
 *   `ArrayBuffer`；生成签名写的是 `number[]`，这里都接住，由 `screenshot.ts` 归一成 `Uint8Array`；
 * - `screenshot_overlay_commit` 的请求体就是 PNG 原始字节（`InvokeBody::Raw`），生成签名里没有这个参数。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type {
  CommandSignatures as G,
  ScreenshotEvent as GeneratedScreenshotEvent,
  ScreenshotOverlayBootstrap as GeneratedScreenshotOverlayBootstrap,
  ScreenshotSettings as GeneratedScreenshotSettings,
  ScreenshotSettingsPatch as GeneratedScreenshotSettingsPatch,
  ScreenshotStartResult as GeneratedScreenshotStartResult,
} from "../generated/commands";

/** 从生成签名取 scope token 类型，不 import `accountScope.ts`（会和 `invoke.ts` / `commands.ts` 成环）。 */
type ScopeToken = Parameters<G["screenshotSettingsSet"]>[1];

export type ScreenshotHotkeyState =
  | "registered"
  | "conflict"
  | "invalid"
  | "failed"
  | "disabled"
  | "suspended"
  | "unsupported";

export interface ScreenshotSettings {
  /** 规范化快捷键，如 `Alt+A`、`Ctrl+Shift+X`；`""` = 不用快捷键。 */
  hotkey: string;
  hide_window: boolean;
  auto_send: boolean;
  hotkey_state: ScreenshotHotkeyState;
}

export interface ScreenshotSettingsPatch {
  hotkey?: string;
  hide_window?: boolean;
  auto_send?: boolean;
}

export interface ScreenshotOverlayBootstrap {
  session_id: string;
  monitor_index: number;
  monitor_count: number;
  /** 本屏在虚拟桌面上的位置与大小（物理像素）。 */
  physical: { x: number; y: number; width: number; height: number };
  scale_factor: number;
}

export interface ScreenshotStartResult {
  session_id: string;
}

export type ScreenshotEndOutcome = "committed" | "cancelled" | "failed";

/**
 * `screenshot_event` 的载荷。`captured` 只发目标窗口；`overlay_active` 只经框选窗口的通道发；
 * `hotkey_state` / `ended` 发所有应用窗口。
 */
export type ScreenshotEvent =
  | {
      kind: "captured";
      session_id: string;
      target_label: string;
      width: number;
      height: number;
      byte_len: number;
      auto_send: boolean;
    }
  | { kind: "ended"; session_id: string; outcome: ScreenshotEndOutcome; code: string | null }
  | { kind: "hotkey_state"; hotkey: string; state: ScreenshotHotkeyState }
  | { kind: "overlay_active"; session_id: string; monitor_index: number };

/** 原始字节响应：宿主 `InvokeResponseBody::Raw` 到前端是 `ArrayBuffer`，旧式为数字数组。 */
export type ScreenshotByteBody = ArrayBuffer | Uint8Array | number[];

export interface ScreenshotCommandContracts {
  screenshot_settings_get: { result: ScreenshotSettings };
  screenshot_settings_set: {
    args: { patch: ScreenshotSettingsPatch; scopeToken: ScopeToken };
    result: ScreenshotSettings;
  };
  screenshot_hotkey_suspend: { args: { suspended: boolean }; result: null };
  screenshot_start: { result: ScreenshotStartResult };
  screenshot_result_take: { args: { sessionId: string }; result: ScreenshotByteBody };
  /** `channel` 是 `Channel.toJSON()` 的 id 串（codegen 会去掉 Channel 类型，同 `plugin_window_listen`）。 */
  screenshot_overlay_bootstrap: { args: { channel: string }; result: ScreenshotOverlayBootstrap };
  screenshot_overlay_frame: { result: ScreenshotByteBody };
  screenshot_overlay_ready: { result: null };
  screenshot_overlay_claim: { result: null };
  /** 请求体是 PNG 原始字节本身，不包在对象里。 */
  screenshot_overlay_commit: { args: Uint8Array; result: null };
  screenshot_overlay_cancel: { result: null };
}

// ---- 与生成物对齐（宿主改了字段，这里编译报错） ----
type Assert<T extends true> = T;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Fits<A, B> = [A] extends [B] ? true : false;

export type ScreenshotWireCheck = [
  Assert<Same<ScreenshotEvent, GeneratedScreenshotEvent>>,
  Assert<Same<ScreenshotSettings, GeneratedScreenshotSettings>>,
  Assert<Same<ScreenshotOverlayBootstrap, GeneratedScreenshotOverlayBootstrap>>,
  Assert<Same<ScreenshotStartResult, GeneratedScreenshotStartResult>>,
  // 生成物的可选项是 `T | null`，手写的更窄，单向即可。
  Assert<Fits<ScreenshotSettingsPatch, GeneratedScreenshotSettingsPatch>>,
];
