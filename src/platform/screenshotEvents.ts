/**
 * 输入框截图的宿主事件（0.4.6），由 `events.ts` 展开进 `EVENT.HOST`、并入 `HostEventPayloadMap`。
 * 名称真相源 `src-tauri/src/ipc/constants/screenshot_events.rs`，详见 `docs/events.md` §2.72。
 * 业务代码不直接订阅，一律经 `screenshot.ts` 的 `listenScreenshotEvent`。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type { ScreenshotEvent } from "./screenshotCommands";

export const SCREENSHOT_HOST_EVENT = {
  /** 截图会话事件，按 `kind` 区分；`captured` 只发目标窗口，其余发所有应用窗口。 */
  SCREENSHOT_EVENT: HOST_EVENT.SCREENSHOT_EVENT,
} as const;

/** `SCREENSHOT_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface ScreenshotHostEventPayloadMap {
  [SCREENSHOT_HOST_EVENT.SCREENSHOT_EVENT]: ScreenshotEvent;
}
